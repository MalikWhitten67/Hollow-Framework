/* UIA (Windows UI Automation) bridge. Included at the end of windows.c.

   Parses the "hollow-a11y-v1" encoded accessibility tree pushed from the TS
   runtime and exposes it as an in-process UIA provider attached to the window
   through WM_GETOBJECT (UiaReturnRawElementProvider). Assistive-technology
   actions (invoke, toggle, select, expand, collapse, focus, set value) are
   queued into hollow_core.c's action queue and drained by the TS runtime.

   uiautomationcore.dll and oleaut32.dll entry points are resolved at runtime
   so the backend does not need extra link libraries. */
#ifndef INITGUID
#define INITGUID
#endif
#ifndef COBJMACROS
#define COBJMACROS
#endif
#include <stddef.h>
#include <objbase.h>
#include <uiautomationcore.h>
#include <uiautomationcoreapi.h>
#include <uiautomationclient.h>

#define HOLLOW_UIA_MAX_NODES 768
#define HOLLOW_UIA_MAX_RECORDS (HOLLOW_UIA_MAX_NODES - 1)

/* Pattern availability bits. */
#define UIA_PAT_INVOKE       1
#define UIA_PAT_TOGGLE       2
#define UIA_PAT_VALUE        4
#define UIA_PAT_RANGE        8
#define UIA_PAT_SELECTION    16
#define UIA_PAT_EXPAND       32

typedef struct UiaNode UiaNode;

struct UiaNode {
    IRawElementProviderSimple simple;
    IRawElementProviderFragment frag;
    IRawElementProviderFragmentRoot root;
    IInvokeProvider invoke;
    IToggleProvider toggle;
    IValueProvider value;
    IRangeValueProvider range;
    ISelectionItemProvider sel_item;
    IExpandCollapseProvider expand;

    int in_use;
    int is_root;
    int index;
    int parent;          /* parent slot index (0 = implicit root) */
    int first_child;
    int last_child;
    int next_sibling;
    int prev_sibling;
    char *id;
    char *role;
    char *name;
    char *desc;
    char *value_text;
    char *actions;
    char *live;
    unsigned int flags;
    int tab_index;
    int level;
    int has_min;
    int has_max;
    int has_now;
    double min;
    double max;
    double now;
    unsigned int patterns;
    int control_type;
    int x;
    int y;
    int w;
    int h;
};

static UiaNode g_uia_nodes[HOLLOW_UIA_MAX_NODES + 1];
static int g_uia_count = 0;
static int g_uia_initialized = 0;
static HWND g_uia_hwnd = NULL;
static int g_uia_last_focus = -1;
static int g_uia_last_top_count = 0;
static int g_uia_last_count = -1;

/* Resolved entry points (uiautomationcore.dll / oleaut32.dll). */
typedef LRESULT (WINAPI *UiaReturnRawElementProvider_t)(HWND, WPARAM, LPARAM, IRawElementProviderSimple *);
typedef HRESULT (WINAPI *UiaRaiseAutomationEvent_t)(IRawElementProviderSimple *, EVENTID);
typedef HRESULT (WINAPI *UiaRaiseStructureChangedEvent_t)(IRawElementProviderSimple *, enum StructureChangeType, int *, int);
typedef HRESULT (WINAPI *UiaRaiseNotificationEvent_t)(IRawElementProviderSimple *, enum NotificationKind, enum NotificationProcessing, BSTR, BSTR);
typedef BOOL (WINAPI *UiaClientsAreListening_t)(void);
typedef BSTR (WINAPI *SysAllocString_t)(const OLECHAR *);
typedef void (WINAPI *SysFreeString_t)(BSTR);
typedef SAFEARRAY *(WINAPI *SafeArrayCreateVector_t)(VARTYPE, LONG, ULONG);
typedef HRESULT (WINAPI *SafeArrayAccessData_t)(SAFEARRAY *, void **);
typedef HRESULT (WINAPI *SafeArrayUnaccessData_t)(SAFEARRAY *);

static UiaReturnRawElementProvider_t p_uia_return_provider = NULL;
static UiaRaiseAutomationEvent_t p_uia_raise_event = NULL;
static UiaRaiseStructureChangedEvent_t p_uia_raise_structure = NULL;
static UiaRaiseNotificationEvent_t p_uia_raise_notification = NULL;
static UiaClientsAreListening_t p_uia_clients_listening = NULL;
static SysAllocString_t p_sys_alloc_string = NULL;
static SysFreeString_t p_sys_free_string = NULL;
static SafeArrayCreateVector_t p_safe_array_create_vector = NULL;
static SafeArrayAccessData_t p_safe_array_access_data = NULL;
static SafeArrayUnaccessData_t p_safe_array_unaccess_data = NULL;

static UiaNode *uia_node_from(void *ptr, size_t field_offset) {
    return (UiaNode *)((char *)ptr - field_offset);
}

static void uia_clear_node_strings(UiaNode *n) {
    free(n->id); n->id = NULL;
    free(n->role); n->role = NULL;
    free(n->name); n->name = NULL;
    free(n->desc); n->desc = NULL;
    free(n->value_text); n->value_text = NULL;
    free(n->actions); n->actions = NULL;
    free(n->live); n->live = NULL;
}

static void uia_set_string(char **dst, const char *src) {
    free(*dst);
    *dst = (src && *src) ? hollow_strdup(src) : NULL;
}

static char *uia_strdup_n(const char *src, size_t len) {
    char *out = (char *)malloc(len + 1);
    if (!out) return NULL;
    memcpy(out, src, len);
    out[len] = '\0';
    return out;
}

static BSTR uia_bstr_from_utf8(const char *text) {
    if (!p_sys_alloc_string) return NULL;
    if (!text) text = "";
    int wide_len = MultiByteToWideChar(CP_UTF8, 0, text, -1, NULL, 0);
    if (wide_len <= 0) return p_sys_alloc_string(L"");
    wchar_t *wide = (wchar_t *)malloc((size_t)wide_len * sizeof(wchar_t));
    if (!wide) return p_sys_alloc_string(L"");
    MultiByteToWideChar(CP_UTF8, 0, text, -1, wide, wide_len);
    BSTR result = p_sys_alloc_string(wide);
    free(wide);
    return result;
}

static char *uia_utf8_from_wide(const wchar_t *wide) {
    if (!wide) return NULL;
    int needed = WideCharToMultiByte(CP_UTF8, 0, wide, -1, NULL, 0, NULL, NULL);
    if (needed <= 0) return NULL;
    char *out = (char *)malloc((size_t)needed);
    if (!out) return NULL;
    WideCharToMultiByte(CP_UTF8, 0, wide, -1, out, needed, NULL, NULL);
    return out;
}

static void uia_push_action(const char *action, const char *id, const char *key, const char *value_text) {
    /* Builds {"action":"..","id":".."[,"key":"value"]} with JSON string escaping. */
    size_t cap = 128 + strlen(action) + (id ? strlen(id) : 0) + (value_text ? strlen(value_text) : 0);
    char *json = (char *)malloc(cap);
    if (!json) return;
    size_t len = 0;
    #define UIA_APPEND_RAW(s) do { const char *s_ = (s); size_t n_ = strlen(s_); if (len + n_ + 1 > cap) { cap = (len + n_) * 2 + 64; char *g_ = (char *)realloc(json, cap); if (!g_) { free(json); return; } json = g_; } memcpy(json + len, s_, n_); len += n_; json[len] = '\0'; } while (0)
    #define UIA_APPEND_ESC(s) do { const char *s_ = (s) ? (s) : ""; if (len + 8 > cap) { cap = (len + 8) * 2 + 64; char *g_ = (char *)realloc(json, cap); if (!g_) { free(json); return; } json = g_; } json[len++] = '"'; for (const unsigned char *p_ = (const unsigned char *)s_; *p_; p_++) { if (len + 8 > cap) { cap = cap * 2 + 64; char *g_ = (char *)realloc(json, cap); if (!g_) { free(json); return; } json = g_; } if (*p_ == '"' || *p_ == '\\') { json[len++] = '\\'; json[len++] = (char)*p_; } else if (*p_ < 0x20) { len += (size_t)snprintf(json + len, cap - len, "\\u%04x", *p_); } else { json[len++] = (char)*p_; } } json[len++] = '"'; json[len] = '\0'; } while (0)
    UIA_APPEND_RAW("{\"action\":");
    UIA_APPEND_ESC(action);
    UIA_APPEND_RAW(",\"id\":");
    UIA_APPEND_ESC(id);
    if (key && value_text) {
        UIA_APPEND_RAW(",\"");
        UIA_APPEND_RAW(key);
        UIA_APPEND_RAW("\":");
        UIA_APPEND_ESC(value_text);
    }
    UIA_APPEND_RAW("}");
    hollow_platform_push_a11y_action(json);
    #undef UIA_APPEND_RAW
    #undef UIA_APPEND_ESC
    free(json);
}

/* --- interface tables (filled after the implementations below) --- */
static IRawElementProviderSimpleVtbl g_uia_simple_vtbl;
static IRawElementProviderFragmentVtbl g_uia_frag_vtbl;
static IRawElementProviderFragmentRootVtbl g_uia_root_vtbl;
static IInvokeProviderVtbl g_uia_invoke_vtbl;
static IToggleProviderVtbl g_uia_toggle_vtbl;
static IValueProviderVtbl g_uia_value_vtbl;
static IRangeValueProviderVtbl g_uia_range_vtbl;
static ISelectionItemProviderVtbl g_uia_sel_vtbl;
static IExpandCollapseProviderVtbl g_uia_expand_vtbl;

static void uia_init_once(void);

static HRESULT uia_query_interface(UiaNode *n, REFIID riid, void **ppv) {
    if (!ppv) return E_POINTER;
    *ppv = NULL;
    if (!n) return E_NOINTERFACE;
    if (IsEqualIID(riid, &IID_IUnknown) || IsEqualIID(riid, &IID_IRawElementProviderFragment)) {
        *ppv = &n->frag;
    } else if (IsEqualIID(riid, &IID_IRawElementProviderSimple)) {
        *ppv = &n->simple;
    } else if (n->is_root && IsEqualIID(riid, &IID_IRawElementProviderFragmentRoot)) {
        *ppv = &n->root;
    } else if ((n->patterns & UIA_PAT_INVOKE) && IsEqualIID(riid, &IID_IInvokeProvider)) {
        *ppv = &n->invoke;
    } else if ((n->patterns & UIA_PAT_TOGGLE) && IsEqualIID(riid, &IID_IToggleProvider)) {
        *ppv = &n->toggle;
    } else if ((n->patterns & UIA_PAT_VALUE) && IsEqualIID(riid, &IID_IValueProvider)) {
        *ppv = &n->value;
    } else if ((n->patterns & UIA_PAT_RANGE) && IsEqualIID(riid, &IID_IRangeValueProvider)) {
        *ppv = &n->range;
    } else if ((n->patterns & UIA_PAT_SELECTION) && IsEqualIID(riid, &IID_ISelectionItemProvider)) {
        *ppv = &n->sel_item;
    } else if ((n->patterns & UIA_PAT_EXPAND) && IsEqualIID(riid, &IID_IExpandCollapseProvider)) {
        *ppv = &n->expand;
    }
    return *ppv ? S_OK : E_NOINTERFACE;
}

/* --- IRawElementProviderSimple --- */
static HRESULT STDMETHODCALLTYPE uia_simple_qi(IRawElementProviderSimple *This, REFIID riid, void **ppv) {
    return uia_query_interface(uia_node_from(This, offsetof(UiaNode, simple)), riid, ppv);
}
static ULONG STDMETHODCALLTYPE uia_simple_addref(IRawElementProviderSimple *This) { (void)This; return 1; }
static ULONG STDMETHODCALLTYPE uia_simple_release(IRawElementProviderSimple *This) { (void)This; return 0; }

static HRESULT STDMETHODCALLTYPE uia_get_provider_options(IRawElementProviderSimple *This, enum ProviderOptions *pRetVal) {
    (void)This;
    if (!pRetVal) return E_POINTER;
    *pRetVal = (enum ProviderOptions)(ProviderOptions_ServerSideProvider | ProviderOptions_UseComThreading);
    return S_OK;
}

static HRESULT STDMETHODCALLTYPE uia_get_host_provider(IRawElementProviderSimple *This, IRawElementProviderSimple **pRetVal) {
    (void)This;
    if (pRetVal) *pRetVal = NULL;
    return S_OK;
}

static HRESULT STDMETHODCALLTYPE uia_get_pattern_provider(IRawElementProviderSimple *This, PATTERNID patternId, IUnknown **pRetVal) {
    if (!pRetVal) return E_POINTER;
    *pRetVal = NULL;
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, simple));
    void *out = NULL;
    if (patternId == UIA_InvokePatternId && (n->patterns & UIA_PAT_INVOKE)) out = &n->invoke;
    else if (patternId == UIA_TogglePatternId && (n->patterns & UIA_PAT_TOGGLE)) out = &n->toggle;
    else if (patternId == UIA_ValuePatternId && (n->patterns & UIA_PAT_VALUE)) out = &n->value;
    else if (patternId == UIA_RangeValuePatternId && (n->patterns & UIA_PAT_RANGE)) out = &n->range;
    else if (patternId == UIA_SelectionItemPatternId && (n->patterns & UIA_PAT_SELECTION)) out = &n->sel_item;
    else if (patternId == UIA_ExpandCollapsePatternId && (n->patterns & UIA_PAT_EXPAND)) out = &n->expand;
    *pRetVal = (IUnknown *)out;
    return S_OK;
}

static HRESULT uia_variant_bstr(VARIANT *out, const char *text) {
    memset(out, 0, sizeof(*out));
    out->vt = VT_BSTR;
    out->bstrVal = uia_bstr_from_utf8(text ? text : "");
    if (!out->bstrVal) out->vt = VT_EMPTY;
    return S_OK;
}

static HRESULT uia_variant_bool(VARIANT *out, int value) {
    memset(out, 0, sizeof(*out));
    out->vt = VT_BOOL;
    out->boolVal = value ? VARIANT_TRUE : VARIANT_FALSE;
    return S_OK;
}

static HRESULT uia_variant_i4(VARIANT *out, int value) {
    memset(out, 0, sizeof(*out));
    out->vt = VT_I4;
    out->lVal = value;
    return S_OK;
}

static HRESULT uia_variant_r8(VARIANT *out, double value) {
    memset(out, 0, sizeof(*out));
    out->vt = VT_R8;
    out->dblVal = value;
    return S_OK;
}

static HRESULT uia_variant_rect(VARIANT *out, double x, double y, double w, double h) {
    memset(out, 0, sizeof(*out));
    if (!p_safe_array_create_vector || !p_safe_array_access_data || !p_safe_array_unaccess_data) return S_OK;
    SAFEARRAY *sa = p_safe_array_create_vector(VT_R8, 0, 4);
    if (!sa) return S_OK;
    double *data = NULL;
    if (p_safe_array_access_data(sa, (void **)&data) == S_OK && data) {
        data[0] = x; data[1] = y; data[2] = w; data[3] = h;
        p_safe_array_unaccess_data(sa);
    }
    out->vt = VT_R8 | VT_ARRAY;
    out->parray = sa;
    return S_OK;
}

static HRESULT uia_screen_bounds(UiaNode *n, double *x, double *y, double *w, double *h, int client) {
    *x = *y = *w = *h = 0;
    if (!g_uia_hwnd) return S_OK;
    if (n->is_root || client) {
        RECT rc = { 0, 0, 0, 0 };
        if (!GetClientRect(g_uia_hwnd, &rc)) return S_OK;
        POINT origin = { 0, 0 };
        ClientToScreen(g_uia_hwnd, &origin);
        *x = (double)origin.x;
        *y = (double)origin.y;
        *w = (double)(rc.right - rc.left);
        *h = (double)(rc.bottom - rc.top);
        return S_OK;
    }
    POINT origin = { 0, 0 };
    ClientToScreen(g_uia_hwnd, &origin);
    *x = (double)(n->x + origin.x);
    *y = (double)(n->y + origin.y);
    *w = (double)n->w;
    *h = (double)n->h;
    return S_OK;
}

static HRESULT STDMETHODCALLTYPE uia_get_property_value(IRawElementProviderSimple *This, PROPERTYID propertyId, VARIANT *pRetVal) {
    if (!pRetVal) return E_POINTER;
    memset(pRetVal, 0, sizeof(*pRetVal));
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, simple));
    switch (propertyId) {
    case UIA_NamePropertyId: return uia_variant_bstr(pRetVal, n->name ? n->name : "");
    case UIA_AutomationIdPropertyId: return uia_variant_bstr(pRetVal, n->id ? n->id : "");
    case UIA_HelpTextPropertyId: return uia_variant_bstr(pRetVal, n->desc ? n->desc : "");
    case UIA_FrameworkIdPropertyId: return uia_variant_bstr(pRetVal, "Hollow");
    case UIA_ClassNamePropertyId: return uia_variant_bstr(pRetVal, n->role ? n->role : "");
    case UIA_LocalizedControlTypePropertyId: return uia_variant_bstr(pRetVal, n->role ? n->role : "");
    case UIA_ControlTypePropertyId: return uia_variant_i4(pRetVal, n->control_type);
    case UIA_IsEnabledPropertyId: return uia_variant_bool(pRetVal, !(n->flags & 1u));
    case UIA_IsKeyboardFocusablePropertyId: return uia_variant_bool(pRetVal, (n->flags & 8192u) != 0);
    case UIA_HasKeyboardFocusPropertyId: return uia_variant_bool(pRetVal, (n->flags & 4096u) != 0);
    case UIA_IsContentElementPropertyId: return uia_variant_bool(pRetVal, !n->is_root);
    case UIA_IsControlElementPropertyId: return uia_variant_bool(pRetVal, 1);
    case UIA_IsOffscreenPropertyId: return uia_variant_bool(pRetVal, 0);
    case UIA_IsPasswordPropertyId: return uia_variant_bool(pRetVal, 0);
    case UIA_IsRequiredForFormPropertyId: return uia_variant_bool(pRetVal, (n->flags & 64u) != 0);
    case UIA_ValueValuePropertyId: return uia_variant_bstr(pRetVal, n->value_text ? n->value_text : "");
    case UIA_ValueIsReadOnlyPropertyId: return uia_variant_bool(pRetVal, (n->flags & 256u) != 0);
    case UIA_RangeValueValuePropertyId: return uia_variant_r8(pRetVal, n->has_now ? n->now : 0);
    case UIA_RangeValueMinimumPropertyId: return uia_variant_r8(pRetVal, n->has_min ? n->min : 0);
    case UIA_RangeValueMaximumPropertyId: return uia_variant_r8(pRetVal, n->has_max ? n->max : 0);
    case UIA_RangeValueIsReadOnlyPropertyId:
        return uia_variant_bool(pRetVal, n->control_type == UIA_ProgressBarControlTypeId || (n->flags & 256u) != 0);
    case UIA_ToggleToggleStatePropertyId: {
        if (n->flags & 4u) return uia_variant_i4(pRetVal, (n->flags & 8u) ? ToggleState_Indeterminate : ToggleState_On);
        return uia_variant_i4(pRetVal, ToggleState_Off);
    }
    case UIA_ExpandCollapseExpandCollapseStatePropertyId:
        return uia_variant_i4(pRetVal, (n->flags & 16u) ? ExpandCollapseState_Expanded :
            ((n->flags & 32u) ? ExpandCollapseState_Collapsed : ExpandCollapseState_LeafNode));
    case UIA_SelectionItemIsSelectedPropertyId: return uia_variant_bool(pRetVal, (n->flags & 2u) != 0);
    case UIA_IsInvokePatternAvailablePropertyId: return uia_variant_bool(pRetVal, (n->patterns & UIA_PAT_INVOKE) != 0);
    case UIA_IsTogglePatternAvailablePropertyId: return uia_variant_bool(pRetVal, (n->patterns & UIA_PAT_TOGGLE) != 0);
    case UIA_IsValuePatternAvailablePropertyId: return uia_variant_bool(pRetVal, (n->patterns & UIA_PAT_VALUE) != 0);
    case UIA_IsRangeValuePatternAvailablePropertyId: return uia_variant_bool(pRetVal, (n->patterns & UIA_PAT_RANGE) != 0);
    case UIA_IsSelectionItemPatternAvailablePropertyId: return uia_variant_bool(pRetVal, (n->patterns & UIA_PAT_SELECTION) != 0);
    case UIA_IsExpandCollapsePatternAvailablePropertyId: return uia_variant_bool(pRetVal, (n->patterns & UIA_PAT_EXPAND) != 0);
    case UIA_BoundingRectanglePropertyId: {
        double x, y, w, h;
        uia_screen_bounds(n, &x, &y, &w, &h, 0);
        return uia_variant_rect(pRetVal, x, y, w, h);
    }
    case UIA_LiveSettingPropertyId: {
        int live = (n->live && strcmp(n->live, "assertive") == 0) ? 2 : ((n->live && strcmp(n->live, "polite") == 0) ? 1 : 0);
        return uia_variant_i4(pRetVal, live);
    }
    default:
        return S_OK;
    }
}

/* --- IRawElementProviderFragment --- */
static HRESULT STDMETHODCALLTYPE uia_frag_qi(IRawElementProviderFragment *This, REFIID riid, void **ppv) {
    return uia_query_interface(uia_node_from(This, offsetof(UiaNode, frag)), riid, ppv);
}
static ULONG STDMETHODCALLTYPE uia_frag_addref(IRawElementProviderFragment *This) { (void)This; return 1; }
static ULONG STDMETHODCALLTYPE uia_frag_release(IRawElementProviderFragment *This) { (void)This; return 0; }

static HRESULT STDMETHODCALLTYPE uia_frag_navigate(IRawElementProviderFragment *This, enum NavigateDirection direction, IRawElementProviderFragment **pRetVal) {
    if (!pRetVal) return E_POINTER;
    *pRetVal = NULL;
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, frag));
    UiaNode *target = NULL;
    switch (direction) {
    case NavigateDirection_Parent:
        if (!n->is_root) {
            int parent_slot = (n->parent >= 0 && n->parent <= g_uia_count) ? n->parent : 0;
            target = &g_uia_nodes[parent_slot];
        }
        break;
    case NavigateDirection_NextSibling:
        if (!n->is_root && n->next_sibling > 0 && n->next_sibling <= g_uia_count) target = &g_uia_nodes[n->next_sibling];
        break;
    case NavigateDirection_PreviousSibling:
        if (!n->is_root && n->prev_sibling > 0 && n->prev_sibling <= g_uia_count) target = &g_uia_nodes[n->prev_sibling];
        break;
    case NavigateDirection_FirstChild:
        if (n->first_child > 0 && n->first_child <= g_uia_count) target = &g_uia_nodes[n->first_child];
        break;
    case NavigateDirection_LastChild:
        if (n->last_child > 0 && n->last_child <= g_uia_count) target = &g_uia_nodes[n->last_child];
        break;
    default:
        break;
    }
    if (target) *pRetVal = &target->frag;
    return S_OK;
}

static HRESULT STDMETHODCALLTYPE uia_frag_runtime_id(IRawElementProviderFragment *This, SAFEARRAY **pRetVal) {
    if (!pRetVal) return E_POINTER;
    *pRetVal = NULL;
    if (!p_safe_array_create_vector || !p_safe_array_access_data || !p_safe_array_unaccess_data) return S_OK;
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, frag));
    SAFEARRAY *sa = p_safe_array_create_vector(VT_I4, 0, 2);
    if (!sa) return E_OUTOFMEMORY;
    int *data = NULL;
    if (p_safe_array_access_data(sa, (void **)&data) == S_OK && data) {
        data[0] = 42;
        data[1] = n->is_root ? 1 : n->index + 2;
        p_safe_array_unaccess_data(sa);
    }
    *pRetVal = sa;
    return S_OK;
}

static HRESULT STDMETHODCALLTYPE uia_frag_bounding_rect(IRawElementProviderFragment *This, struct UiaRect *pRetVal) {
    if (!pRetVal) return E_POINTER;
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, frag));
    double x, y, w, h;
    uia_screen_bounds(n, &x, &y, &w, &h, 0);
    pRetVal->left = x;
    pRetVal->top = y;
    pRetVal->width = w;
    pRetVal->height = h;
    return S_OK;
}

static HRESULT STDMETHODCALLTYPE uia_frag_embedded_roots(IRawElementProviderFragment *This, SAFEARRAY **pRetVal) {
    (void)This;
    if (pRetVal) *pRetVal = NULL;
    return S_OK;
}

static HRESULT STDMETHODCALLTYPE uia_frag_set_focus(IRawElementProviderFragment *This) {
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, frag));
    if (n->is_root || !n->id || !*n->id) return S_OK;
    if (g_uia_hwnd) SetForegroundWindow(g_uia_hwnd);
    uia_push_action("focus", n->id, NULL, NULL);
    return S_OK;
}

static HRESULT STDMETHODCALLTYPE uia_frag_root(IRawElementProviderFragment *This, IRawElementProviderFragmentRoot **pRetVal) {
    (void)This;
    if (!pRetVal) return E_POINTER;
    *pRetVal = &g_uia_nodes[0].root;
    return S_OK;
}

/* --- IRawElementProviderFragmentRoot --- */
static HRESULT STDMETHODCALLTYPE uia_root_qi(IRawElementProviderFragmentRoot *This, REFIID riid, void **ppv) {
    return uia_query_interface(uia_node_from(This, offsetof(UiaNode, root)), riid, ppv);
}
static ULONG STDMETHODCALLTYPE uia_root_addref(IRawElementProviderFragmentRoot *This) { (void)This; return 1; }
static ULONG STDMETHODCALLTYPE uia_root_release(IRawElementProviderFragmentRoot *This) { (void)This; return 0; }

static HRESULT STDMETHODCALLTYPE uia_root_from_point(IRawElementProviderFragmentRoot *This, double x, double y, IRawElementProviderFragment **pRetVal) {
    (void)This;
    if (!pRetVal) return E_POINTER;
    *pRetVal = NULL;
    POINT origin = { 0, 0 };
    if (g_uia_hwnd) ClientToScreen(g_uia_hwnd, &origin);
    double lx = x - origin.x;
    double ly = y - origin.y;
    /* Prefer the deepest (last in pre-order) node whose rect contains the point. */
    UiaNode *best = &g_uia_nodes[0];
    for (int i = 1; i <= g_uia_count; i++) {
        UiaNode *n = &g_uia_nodes[i];
        if (!n->in_use) continue;
        if (lx >= n->x && ly >= n->y && lx < n->x + n->w && ly < n->y + n->h) best = n;
    }
    *pRetVal = &best->frag;
    return S_OK;
}

static HRESULT STDMETHODCALLTYPE uia_root_get_focus(IRawElementProviderFragmentRoot *This, IRawElementProviderFragment **pRetVal) {
    (void)This;
    if (!pRetVal) return E_POINTER;
    *pRetVal = NULL;
    for (int i = 1; i <= g_uia_count; i++) {
        UiaNode *n = &g_uia_nodes[i];
        if (n->in_use && (n->flags & 4096u)) { *pRetVal = &n->frag; break; }
    }
    return S_OK;
}

/* --- pattern interfaces --- */
#define UIA_DEFINE_PATTERN_IUNKNOWN(iface, field) \
static HRESULT STDMETHODCALLTYPE iface##_qi(iface *This, REFIID riid, void **ppv) { \
    return uia_query_interface(uia_node_from(This, offsetof(UiaNode, field)), riid, ppv); } \
static ULONG STDMETHODCALLTYPE iface##_addref(iface *This) { (void)This; return 1; } \
static ULONG STDMETHODCALLTYPE iface##_release(iface *This) { (void)This; return 0; }

UIA_DEFINE_PATTERN_IUNKNOWN(IInvokeProvider, invoke)
UIA_DEFINE_PATTERN_IUNKNOWN(IToggleProvider, toggle)
UIA_DEFINE_PATTERN_IUNKNOWN(IValueProvider, value)
UIA_DEFINE_PATTERN_IUNKNOWN(IRangeValueProvider, range)
UIA_DEFINE_PATTERN_IUNKNOWN(ISelectionItemProvider, sel_item)
UIA_DEFINE_PATTERN_IUNKNOWN(IExpandCollapseProvider, expand)

static HRESULT STDMETHODCALLTYPE uia_invoke_invoke(IInvokeProvider *This) {
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, invoke));
    if (n->flags & 1u) return UIA_E_ELEMENTNOTENABLED;
    uia_push_action("invoke", n->id, NULL, NULL);
    return S_OK;
}

static HRESULT STDMETHODCALLTYPE uia_toggle_toggle(IToggleProvider *This) {
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, toggle));
    if (n->flags & 1u) return UIA_E_ELEMENTNOTENABLED;
    uia_push_action("toggle", n->id, NULL, NULL);
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE uia_toggle_state(IToggleProvider *This, enum ToggleState *pRetVal) {
    if (!pRetVal) return E_POINTER;
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, toggle));
    if (n->flags & 4u) *pRetVal = (n->flags & 8u) ? ToggleState_Indeterminate : ToggleState_On;
    else *pRetVal = ToggleState_Off;
    return S_OK;
}

static HRESULT STDMETHODCALLTYPE uia_value_set(IValueProvider *This, LPCWSTR val) {
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, value));
    if (n->flags & 1u) return UIA_E_ELEMENTNOTENABLED;
    if (n->flags & 256u) return UIA_E_NOTSUPPORTED;
    char *utf8 = uia_utf8_from_wide(val ? val : L"");
    if (!utf8) return E_OUTOFMEMORY;
    uia_push_action("setvalue", n->id, "value", utf8);
    free(utf8);
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE uia_value_get(IValueProvider *This, BSTR *pRetVal) {
    if (!pRetVal) return E_POINTER;
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, value));
    *pRetVal = uia_bstr_from_utf8(n->value_text ? n->value_text : "");
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE uia_value_readonly(IValueProvider *This, WINBOOL *pRetVal) {
    if (!pRetVal) return E_POINTER;
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, value));
    *pRetVal = (n->flags & 256u) ? TRUE : FALSE;
    return S_OK;
}

static HRESULT STDMETHODCALLTYPE uia_range_set(IRangeValueProvider *This, double val) {
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, range));
    if (n->flags & 1u) return UIA_E_ELEMENTNOTENABLED;
    if ((n->flags & 256u) || n->control_type == UIA_ProgressBarControlTypeId) return UIA_E_NOTSUPPORTED;
    if (n->has_min && val < n->min) val = n->min;
    if (n->has_max && val > n->max) val = n->max;
    char number[64];
    snprintf(number, sizeof(number), "%.6g", val);
    uia_push_action("setvalue", n->id, "value", number);
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE uia_range_get(IRangeValueProvider *This, double *pRetVal) {
    if (!pRetVal) return E_POINTER;
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, range));
    *pRetVal = n->has_now ? n->now : 0;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE uia_range_readonly(IRangeValueProvider *This, WINBOOL *pRetVal) {
    if (!pRetVal) return E_POINTER;
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, range));
    *pRetVal = ((n->flags & 256u) || n->control_type == UIA_ProgressBarControlTypeId) ? TRUE : FALSE;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE uia_range_max(IRangeValueProvider *This, double *pRetVal) {
    if (!pRetVal) return E_POINTER;
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, range));
    *pRetVal = n->has_max ? n->max : 0;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE uia_range_min(IRangeValueProvider *This, double *pRetVal) {
    if (!pRetVal) return E_POINTER;
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, range));
    *pRetVal = n->has_min ? n->min : 0;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE uia_range_large(IRangeValueProvider *This, double *pRetVal) {
    if (!pRetVal) return E_POINTER;
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, range));
    double span = (n->has_max && n->has_min) ? (n->max - n->min) : 0;
    *pRetVal = span > 0 ? span / 10.0 : 1.0;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE uia_range_small(IRangeValueProvider *This, double *pRetVal) {
    if (!pRetVal) return E_POINTER;
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, range));
    double span = (n->has_max && n->has_min) ? (n->max - n->min) : 0;
    *pRetVal = span > 0 ? span / 100.0 : 0.1;
    return S_OK;
}

static HRESULT STDMETHODCALLTYPE uia_sel_select(ISelectionItemProvider *This) {
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, sel_item));
    if (n->flags & 1u) return UIA_E_ELEMENTNOTENABLED;
    uia_push_action("select", n->id, NULL, NULL);
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE uia_sel_add(ISelectionItemProvider *This) { return uia_sel_select(This); }
static HRESULT STDMETHODCALLTYPE uia_sel_remove(ISelectionItemProvider *This) { (void)This; return E_NOTIMPL; }
static HRESULT STDMETHODCALLTYPE uia_sel_selected(ISelectionItemProvider *This, WINBOOL *pRetVal) {
    if (!pRetVal) return E_POINTER;
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, sel_item));
    *pRetVal = (n->flags & 2u) ? TRUE : FALSE;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE uia_sel_container(ISelectionItemProvider *This, IRawElementProviderSimple **pRetVal) {
    if (!pRetVal) return E_POINTER;
    *pRetVal = NULL;
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, sel_item));
    int parent_slot = (n->parent >= 0 && n->parent <= g_uia_count) ? n->parent : 0;
    *pRetVal = &g_uia_nodes[parent_slot].simple;
    return S_OK;
}

static HRESULT STDMETHODCALLTYPE uia_expand_expand(IExpandCollapseProvider *This) {
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, expand));
    if (n->flags & 1u) return UIA_E_ELEMENTNOTENABLED;
    uia_push_action("expand", n->id, NULL, NULL);
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE uia_expand_collapse(IExpandCollapseProvider *This) {
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, expand));
    if (n->flags & 1u) return UIA_E_ELEMENTNOTENABLED;
    uia_push_action("collapse", n->id, NULL, NULL);
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE uia_expand_state(IExpandCollapseProvider *This, enum ExpandCollapseState *pRetVal) {
    if (!pRetVal) return E_POINTER;
    UiaNode *n = uia_node_from(This, offsetof(UiaNode, expand));
    if (n->flags & 16u) *pRetVal = ExpandCollapseState_Expanded;
    else if (n->flags & 32u) *pRetVal = ExpandCollapseState_Collapsed;
    else *pRetVal = ExpandCollapseState_LeafNode;
    return S_OK;
}

/* --- role mapping and tree parsing --- */

static int uia_control_type_for_role(const char *role) {
    if (!role) return UIA_GroupControlTypeId;
    if (!strcmp(role, "button") || !strcmp(role, "menuitem") || !strcmp(role, "menuitemcheckbox") ||
        !strcmp(role, "menuitemradio") || !strcmp(role, "switch")) return UIA_ButtonControlTypeId;
    if (!strcmp(role, "link")) return UIA_HyperlinkControlTypeId;
    if (!strcmp(role, "textbox") || !strcmp(role, "searchbox")) return UIA_EditControlTypeId;
    if (!strcmp(role, "checkbox")) return UIA_CheckBoxControlTypeId;
    if (!strcmp(role, "radio")) return UIA_RadioButtonControlTypeId;
    if (!strcmp(role, "combobox")) return UIA_ComboBoxControlTypeId;
    if (!strcmp(role, "listbox") || !strcmp(role, "list") || !strcmp(role, "feed") || !strcmp(role, "directory")) return UIA_ListControlTypeId;
    if (!strcmp(role, "option") || !strcmp(role, "listitem")) return UIA_ListItemControlTypeId;
    if (!strcmp(role, "slider")) return UIA_SliderControlTypeId;
    if (!strcmp(role, "spinbutton")) return UIA_SpinnerControlTypeId;
    if (!strcmp(role, "progressbar") || !strcmp(role, "meter")) return UIA_ProgressBarControlTypeId;
    if (!strcmp(role, "scrollbar")) return UIA_ScrollBarControlTypeId;
    if (!strcmp(role, "tablist")) return UIA_TabControlTypeId;
    if (!strcmp(role, "tab")) return UIA_TabItemControlTypeId;
    if (!strcmp(role, "menu")) return UIA_MenuControlTypeId;
    if (!strcmp(role, "menubar")) return UIA_MenuBarControlTypeId;
    if (!strcmp(role, "tree")) return UIA_TreeControlTypeId;
    if (!strcmp(role, "treeitem")) return UIA_TreeItemControlTypeId;
    if (!strcmp(role, "table")) return UIA_TableControlTypeId;
    if (!strcmp(role, "grid") || !strcmp(role, "treegrid")) return UIA_DataGridControlTypeId;
    if (!strcmp(role, "row") || !strcmp(role, "cell") || !strcmp(role, "gridcell") || !strcmp(role, "columnheader") || !strcmp(role, "rowheader")) return UIA_DataItemControlTypeId;
    if (!strcmp(role, "dialog") || !strcmp(role, "alertdialog")) return UIA_WindowControlTypeId;
    if (!strcmp(role, "img") || !strcmp(role, "figure")) return UIA_ImageControlTypeId;
    if (!strcmp(role, "separator")) return UIA_SeparatorControlTypeId;
    if (!strcmp(role, "toolbar")) return UIA_ToolBarControlTypeId;
    if (!strcmp(role, "tooltip")) return UIA_ToolTipControlTypeId;
    if (!strcmp(role, "document") || !strcmp(role, "article")) return UIA_DocumentControlTypeId;
    if (!strcmp(role, "heading") || !strcmp(role, "paragraph") || !strcmp(role, "strong") ||
        !strcmp(role, "emphasis") || !strcmp(role, "code") || !strcmp(role, "term") ||
        !strcmp(role, "definition") || !strcmp(role, "note")) return UIA_TextControlTypeId;
    return UIA_GroupControlTypeId;
}

static unsigned int uia_patterns_for(const char *role, const char *actions, unsigned int flags) {
    unsigned int patterns = 0;
    if (actions) {
        if (strstr(actions, "toggle")) patterns |= UIA_PAT_TOGGLE;
        if (strstr(actions, "invoke")) patterns |= UIA_PAT_INVOKE;
        if (strstr(actions, "select")) patterns |= UIA_PAT_SELECTION;
        if (strstr(actions, "expand") || strstr(actions, "collapse")) patterns |= UIA_PAT_EXPAND;
    }
    if (role && (!strcmp(role, "textbox") || !strcmp(role, "searchbox") || !strcmp(role, "combobox") || !strcmp(role, "spinbutton")))
        patterns |= UIA_PAT_VALUE;
    if (role && (!strcmp(role, "slider") || !strcmp(role, "progressbar") || !strcmp(role, "meter") ||
                 !strcmp(role, "scrollbar") || !strcmp(role, "spinbutton")))
        patterns |= UIA_PAT_RANGE;
    (void)flags;
    return patterns;
}

static char *uia_field_split(char **cursor, char sep) {
    char *start = *cursor;
    if (!start) return NULL;
    char *end = strchr(start, sep);
    if (end) { *end = '\0'; *cursor = end + 1; }
    else *cursor = NULL;
    return start;
}

static int uia_parse_int(const char *text, int fallback) {
    if (!text || !*text) return fallback;
    return atoi(text);
}

static double uia_parse_double(const char *text, double fallback) {
    if (!text || !*text) return fallback;
    return atof(text);
}

/* Parses the TS-encoded tree into the fixed provider nodes in place. */
static int win32_uia_set_tree_impl(const char *tree) {
    uia_init_once();
    if (!tree || !*tree) return 0;
    if (strncmp(tree, "hollow-a11y-v1\n", 15) != 0) return 0;
    char *copy = hollow_strdup(tree);
    if (!copy) return 0;

    int old_count = g_uia_count;
    int count = 0;
    char *cursor = copy + 15;
    while (*cursor && count < HOLLOW_UIA_MAX_RECORDS) {
        char *line = cursor;
        char *newline = strchr(cursor, '\n');
        if (newline) { *newline = '\0'; cursor = newline + 1; }
        else cursor += strlen(cursor);
        if (!*line) continue;
        char *f[20];
        int nf = 0;
        char *fc = line;
        while (nf < 20) {
            f[nf++] = uia_field_split(&fc, '\x1f');
            if (!f[nf - 1] || !fc) break;
        }
        if (nf < 19) continue;
        UiaNode *n = &g_uia_nodes[count + 1];
        uia_clear_node_strings(n);
        memset(&n->index, 0, sizeof(*n) - offsetof(UiaNode, index));
        n->simple.lpVtbl = &g_uia_simple_vtbl;
        n->frag.lpVtbl = &g_uia_frag_vtbl;
        n->root.lpVtbl = &g_uia_root_vtbl;
        n->invoke.lpVtbl = &g_uia_invoke_vtbl;
        n->toggle.lpVtbl = &g_uia_toggle_vtbl;
        n->value.lpVtbl = &g_uia_value_vtbl;
        n->range.lpVtbl = &g_uia_range_vtbl;
        n->sel_item.lpVtbl = &g_uia_sel_vtbl;
        n->expand.lpVtbl = &g_uia_expand_vtbl;
        n->in_use = 1;
        n->index = count;
        n->parent = uia_parse_int(f[1], -1);
        n->id = uia_strdup_n(f[2], strlen(f[2]));
        n->role = uia_strdup_n(f[3], strlen(f[3]));
        n->name = uia_strdup_n(f[4], strlen(f[4]));
        n->desc = uia_strdup_n(f[5], strlen(f[5]));
        n->value_text = uia_strdup_n(f[6], strlen(f[6]));
        n->flags = (unsigned int)strtoul(f[7] ? f[7] : "0", NULL, 10);
        n->x = uia_parse_int(f[8], 0);
        n->y = uia_parse_int(f[9], 0);
        n->w = uia_parse_int(f[10], 0);
        n->h = uia_parse_int(f[11], 0);
        uia_set_string(&n->actions, f[12]);
        n->tab_index = uia_parse_int(f[13], -999);
        n->level = uia_parse_int(f[14], -1);
        n->has_min = (f[15] && *f[15]) ? 1 : 0;
        n->has_max = (f[16] && *f[16]) ? 1 : 0;
        n->has_now = (f[17] && *f[17]) ? 1 : 0;
        if (n->has_min) n->min = uia_parse_double(f[15], 0);
        if (n->has_max) n->max = uia_parse_double(f[16], 0);
        if (n->has_now) n->now = uia_parse_double(f[17], 0);
        uia_set_string(&n->live, f[18]);
        n->control_type = uia_control_type_for_role(n->role ? n->role : "");
        n->patterns = uia_patterns_for(n->role, n->actions, n->flags);
        count++;
    }
    free(copy);

    /* Build the child/sibling links; the root is node 0. */
    UiaNode *root = &g_uia_nodes[0];
    root->is_root = 1;
    root->in_use = 1;
    root->first_child = root->last_child = 0;
    for (int i = 1; i <= count; i++) {
        UiaNode *n = &g_uia_nodes[i];
        n->first_child = n->last_child = 0;
        n->next_sibling = n->prev_sibling = 0;
        if (n->parent < 0 || n->parent >= count || n->parent >= i - 1) n->parent = -1;
    }
    for (int i = 1; i <= count; i++) {
        UiaNode *n = &g_uia_nodes[i];
        int parent_slot = n->parent >= 0 ? n->parent + 1 : 0;
        UiaNode *p = &g_uia_nodes[parent_slot];
        if (!p->in_use) { parent_slot = 0; p = root; }
        n->parent = parent_slot;
        if (p->last_child) {
            g_uia_nodes[p->last_child].next_sibling = i;
            n->prev_sibling = p->last_child;
        } else {
            p->first_child = i;
        }
        p->last_child = i;
    }
    /* Free leftover records from a larger previous tree. */
    for (int i = count + 1; i <= old_count; i++) {
        uia_clear_node_strings(&g_uia_nodes[i]);
        g_uia_nodes[i].in_use = 0;
        g_uia_nodes[i].first_child = g_uia_nodes[i].last_child = 0;
        g_uia_nodes[i].next_sibling = g_uia_nodes[i].prev_sibling = 0;
    }
    g_uia_count = count;

    /* Notify UIA clients about focus/structure changes when they are listening. */
    if (p_uia_clients_listening && p_uia_clients_listening()) {
        int focus = -1;
        for (int i = 1; i <= count; i++) {
            if (g_uia_nodes[i].flags & 4096u) { focus = i; break; }
        }
        if (focus != g_uia_last_focus) {
            g_uia_last_focus = focus;
            if (p_uia_raise_event && focus > 0)
                p_uia_raise_event(&g_uia_nodes[focus].simple, UIA_AutomationFocusChangedEventId);
        }
        int top_count = 0;
        for (int child = root->first_child; child; child = g_uia_nodes[child].next_sibling) top_count++;
        if (top_count != g_uia_last_top_count || count != g_uia_last_count) {
            g_uia_last_top_count = top_count;
            g_uia_last_count = count;
            if (p_uia_raise_structure)
                p_uia_raise_structure(&root->simple, StructureChangeType_ChildrenInvalidated, NULL, 0);
        }
    }
    return 1;
}

static int win32_uia_handle_wm_getobject(HWND hwnd, WPARAM wp, LPARAM lp, LRESULT *out) {
    if (!out) return 0;
    if ((LONG)wp != (LONG)UiaRootObjectId) return 0;
    uia_init_once();
    if (!p_uia_return_provider) return 0;
    g_uia_hwnd = hwnd;
    *out = p_uia_return_provider(hwnd, wp, lp, &g_uia_nodes[0].simple);
    return 1;
}

static void uia_init_once(void) {
    if (g_uia_initialized) return;
    g_uia_initialized = 1;

    g_uia_simple_vtbl.QueryInterface = uia_simple_qi;
    g_uia_simple_vtbl.AddRef = uia_simple_addref;
    g_uia_simple_vtbl.Release = uia_simple_release;
    g_uia_simple_vtbl.get_ProviderOptions = uia_get_provider_options;
    g_uia_simple_vtbl.GetPatternProvider = uia_get_pattern_provider;
    g_uia_simple_vtbl.GetPropertyValue = uia_get_property_value;
    g_uia_simple_vtbl.get_HostRawElementProvider = uia_get_host_provider;

    g_uia_frag_vtbl.QueryInterface = uia_frag_qi;
    g_uia_frag_vtbl.AddRef = uia_frag_addref;
    g_uia_frag_vtbl.Release = uia_frag_release;
    g_uia_frag_vtbl.Navigate = uia_frag_navigate;
    g_uia_frag_vtbl.GetRuntimeId = uia_frag_runtime_id;
    g_uia_frag_vtbl.get_BoundingRectangle = uia_frag_bounding_rect;
    g_uia_frag_vtbl.GetEmbeddedFragmentRoots = uia_frag_embedded_roots;
    g_uia_frag_vtbl.SetFocus = uia_frag_set_focus;
    g_uia_frag_vtbl.get_FragmentRoot = uia_frag_root;

    g_uia_root_vtbl.QueryInterface = uia_root_qi;
    g_uia_root_vtbl.AddRef = uia_root_addref;
    g_uia_root_vtbl.Release = uia_root_release;
    g_uia_root_vtbl.ElementProviderFromPoint = uia_root_from_point;
    g_uia_root_vtbl.GetFocus = uia_root_get_focus;

    g_uia_invoke_vtbl.QueryInterface = IInvokeProvider_qi;
    g_uia_invoke_vtbl.AddRef = IInvokeProvider_addref;
    g_uia_invoke_vtbl.Release = IInvokeProvider_release;
    g_uia_invoke_vtbl.Invoke = uia_invoke_invoke;

    g_uia_toggle_vtbl.QueryInterface = IToggleProvider_qi;
    g_uia_toggle_vtbl.AddRef = IToggleProvider_addref;
    g_uia_toggle_vtbl.Release = IToggleProvider_release;
    g_uia_toggle_vtbl.Toggle = uia_toggle_toggle;
    g_uia_toggle_vtbl.get_ToggleState = uia_toggle_state;

    g_uia_value_vtbl.QueryInterface = IValueProvider_qi;
    g_uia_value_vtbl.AddRef = IValueProvider_addref;
    g_uia_value_vtbl.Release = IValueProvider_release;
    g_uia_value_vtbl.SetValue = uia_value_set;
    g_uia_value_vtbl.get_Value = uia_value_get;
    g_uia_value_vtbl.get_IsReadOnly = uia_value_readonly;

    g_uia_range_vtbl.QueryInterface = IRangeValueProvider_qi;
    g_uia_range_vtbl.AddRef = IRangeValueProvider_addref;
    g_uia_range_vtbl.Release = IRangeValueProvider_release;
    g_uia_range_vtbl.SetValue = uia_range_set;
    g_uia_range_vtbl.get_Value = uia_range_get;
    g_uia_range_vtbl.get_IsReadOnly = uia_range_readonly;
    g_uia_range_vtbl.get_Maximum = uia_range_max;
    g_uia_range_vtbl.get_Minimum = uia_range_min;
    g_uia_range_vtbl.get_LargeChange = uia_range_large;
    g_uia_range_vtbl.get_SmallChange = uia_range_small;

    g_uia_sel_vtbl.QueryInterface = ISelectionItemProvider_qi;
    g_uia_sel_vtbl.AddRef = ISelectionItemProvider_addref;
    g_uia_sel_vtbl.Release = ISelectionItemProvider_release;
    g_uia_sel_vtbl.Select = uia_sel_select;
    g_uia_sel_vtbl.AddToSelection = uia_sel_add;
    g_uia_sel_vtbl.RemoveFromSelection = uia_sel_remove;
    g_uia_sel_vtbl.get_IsSelected = uia_sel_selected;
    g_uia_sel_vtbl.get_SelectionContainer = uia_sel_container;

    g_uia_expand_vtbl.QueryInterface = IExpandCollapseProvider_qi;
    g_uia_expand_vtbl.AddRef = IExpandCollapseProvider_addref;
    g_uia_expand_vtbl.Release = IExpandCollapseProvider_release;
    g_uia_expand_vtbl.Expand = uia_expand_expand;
    g_uia_expand_vtbl.Collapse = uia_expand_collapse;
    g_uia_expand_vtbl.get_ExpandCollapseState = uia_expand_state;

    HMODULE core = LoadLibraryA("uiautomationcore.dll");
    if (core) {
        p_uia_return_provider = (UiaReturnRawElementProvider_t)(void *)GetProcAddress(core, "UiaReturnRawElementProvider");
        p_uia_raise_event = (UiaRaiseAutomationEvent_t)(void *)GetProcAddress(core, "UiaRaiseAutomationEvent");
        p_uia_raise_structure = (UiaRaiseStructureChangedEvent_t)(void *)GetProcAddress(core, "UiaRaiseStructureChangedEvent");
        p_uia_raise_notification = (UiaRaiseNotificationEvent_t)(void *)GetProcAddress(core, "UiaRaiseNotificationEvent");
        p_uia_clients_listening = (UiaClientsAreListening_t)(void *)GetProcAddress(core, "UiaClientsAreListening");
    }
    HMODULE ole = LoadLibraryA("oleaut32.dll");
    if (ole) {
        p_sys_alloc_string = (SysAllocString_t)(void *)GetProcAddress(ole, "SysAllocString");
        p_sys_free_string = (SysFreeString_t)(void *)GetProcAddress(ole, "SysFreeString");
        p_safe_array_create_vector = (SafeArrayCreateVector_t)(void *)GetProcAddress(ole, "SafeArrayCreateVector");
        p_safe_array_access_data = (SafeArrayAccessData_t)(void *)GetProcAddress(ole, "SafeArrayAccessData");
        p_safe_array_unaccess_data = (SafeArrayUnaccessData_t)(void *)GetProcAddress(ole, "SafeArrayUnaccessData");
    }
    for (int i = 0; i <= HOLLOW_UIA_MAX_NODES; i++) {
        UiaNode *n = &g_uia_nodes[i];
        n->simple.lpVtbl = &g_uia_simple_vtbl;
        n->frag.lpVtbl = &g_uia_frag_vtbl;
        n->root.lpVtbl = &g_uia_root_vtbl;
        n->invoke.lpVtbl = &g_uia_invoke_vtbl;
        n->toggle.lpVtbl = &g_uia_toggle_vtbl;
        n->value.lpVtbl = &g_uia_value_vtbl;
        n->range.lpVtbl = &g_uia_range_vtbl;
        n->sel_item.lpVtbl = &g_uia_sel_vtbl;
        n->expand.lpVtbl = &g_uia_expand_vtbl;
    }
    g_uia_nodes[0].is_root = 1;
    g_uia_nodes[0].in_use = 1;
}

/* --- exported C ABI --- */

HOLLOW_EXPORT float hollow_get_text_scale(void) {
    const char *env = getenv("HOLLOW_TEXT_SCALE");
    if (env && *env) {
        double v = atof(env);
        if (v > 0.0) {
            if (v < 0.5) v = 0.5;
            if (v > 4.0) v = 4.0;
            return (float)v;
        }
    }
    DWORD value = 100;
    DWORD size = sizeof(value);
    DWORD type = 0;
    HKEY key = NULL;
    LONG rc = RegOpenKeyExW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Accessibility", 0, KEY_READ, &key);
    if (rc == ERROR_SUCCESS && key) {
        rc = RegQueryValueExW(key, L"TextScaleFactor", NULL, &type, (LPBYTE)&value, &size);
        if (rc != ERROR_SUCCESS || type != REG_DWORD || value < 50 || value > 400) value = 100;
        RegCloseKey(key);
    }
    return (float)value / 100.0f;
}

HOLLOW_EXPORT int hollow_get_high_contrast(void) {
    const char *env = getenv("HOLLOW_HIGH_CONTRAST");
    if (env && *env) return (env[0] == '1' || env[0] == 't' || env[0] == 'T' || env[0] == 'o' || env[0] == 'O') ? 1 : 0;
    HIGHCONTRASTW hc;
    memset(&hc, 0, sizeof(hc));
    hc.cbSize = sizeof(hc);
    if (SystemParametersInfoW(SPI_GETHIGHCONTRAST, sizeof(hc), &hc, 0))
        return (hc.dwFlags & HCF_HIGHCONTRASTON) ? 1 : 0;
    return 0;
}

HOLLOW_EXPORT int hollow_a11y_set_tree(const char *tree) {
    return win32_uia_set_tree_impl(tree);
}

HOLLOW_EXPORT int hollow_a11y_announce(const char *text, int priority) {
    if (!text || !*text) return 0;
    uia_init_once();
    if (!p_uia_raise_notification) return 0;
    UiaNode *root = &g_uia_nodes[0];
    BSTR message = uia_bstr_from_utf8(text);
    if (!message) return 0;
    BSTR activity = p_sys_alloc_string ? p_sys_alloc_string(L"") : NULL;
    enum NotificationProcessing processing = priority > 0 ? NotificationProcessing_ImportantAll : NotificationProcessing_MostRecent;
    HRESULT hr = p_uia_raise_notification(&root->simple, NotificationKind_Other, processing, message, activity);
    if (p_sys_free_string) {
        if (message) p_sys_free_string(message);
        if (activity) p_sys_free_string(activity);
    }
    return SUCCEEDED(hr) ? 1 : 0;
}
