#include "../hollow.h"
#include <ctype.h>
#include <limits.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define CSS_MAX_RULES 256
#define CSS_MAX_DECLS 32
#define CSS_MAX_COMPUTED 48
#define CSS_MAX_TEXT 256
#define CSS_MAX_SELECTOR 192
#define CSS_MAX_ATTRIBUTES 16

/* Compact string reference: top 2 bits = arena id, low 30 bits = byte offset.
   0 always represents the empty string "". */
typedef uint32_t CssRef;

#define CSS_ARENA_RULE    0u
#define CSS_ARENA_NODE    1u
#define CSS_ARENA_COMPUTE 2u
#define CSS_REF_ARENA(r)  ((unsigned)((r) >> 30))
#define CSS_REF_OFF(r)    ((uint32_t)((r) & 0x3fffffffu))
#define CSS_MAKE_REF(a,o) (((uint32_t)(a) << 30) | ((uint32_t)(o) & 0x3fffffffu))

typedef struct CssArena {
  char *data;
  uint32_t used;
  uint32_t cap;
} CssArena;

typedef struct CssDecl {
  CssRef name;
  CssRef value;
  unsigned char important;
} CssDecl;

typedef struct CssAttribute {
  CssRef name;
  CssRef value;
} CssAttribute;

#define CSS_RULE_SIMPLE_TAG   1u
#define CSS_RULE_SIMPLE_CLASS 2u
#define CSS_RULE_SIMPLE_ID    4u

/* Where a computed declaration came from. The JS runtime only needs to merge
   rules and inline values that changed during normalization; its own inline
   style already holds untouched inline declarations, and layout inherits
   color/font-size/cursor from the parent node. */
#define CSS_ORIGIN_INHERITED      0u
#define CSS_ORIGIN_RULE           1u
#define CSS_ORIGIN_INLINE         2u
#define CSS_ORIGIN_INLINE_CHANGED 3u

typedef struct CssRule {
  uint64_t class_bloom;
  CssRef selector;
  CssRef key_class;
  CssRef key_id;
  CssRef key_tag;
  uint32_t order;
  int specificity;
  uint32_t decl_start;
  unsigned char decl_count;
  unsigned char flags;
} CssRule;

typedef struct CssNode {
  uint64_t class_bloom;
  int parent;
  CssRef tag;
  CssRef id;
  CssRef classes;
  CssRef inline_style;
  CssAttribute attributes[CSS_MAX_ATTRIBUTES];
  CssDecl computed[CSS_MAX_COMPUTED];
  unsigned char style_origin[CSS_MAX_COMPUTED];
  unsigned char attribute_count;
  unsigned char computed_count;
  unsigned char has_text;
} CssNode;

static CssArena arenas[3];
static CssRule rules[CSS_MAX_RULES];
static CssDecl *rule_decls = NULL;
static uint32_t rule_decl_count = 0, rule_decl_cap = 0;
static CssNode *nodes = NULL;
static int node_cap = 0;
static int rule_count = 0, node_count = 0;
static uint32_t source_order = 0;
static char diagnostics[256];
static float viewport_width = 0.0f, viewport_height = 0.0f;

static void arena_reset(int id) {
  CssArena *a = &arenas[id];
  if (a->data && a->cap > 0) {
    a->data[0] = 0;
    a->used = 1;
  } else {
    a->used = 0;
  }
}

static CssRef arena_put_n(int id, const char *s, size_t len) {
  if (!s || len == 0) return 0;
  CssArena *a = &arenas[id];
  if (!a->data) {
    uint32_t init_cap = (id == CSS_ARENA_RULE) ? 4096u : 4096u;
    a->data = (char *)malloc(init_cap);
    if (!a->data) return 0;
    a->cap = init_cap;
    a->data[0] = 0;
    a->used = 1;
  }
  uint32_t need = a->used + (uint32_t)len + 1u;
  if (need > a->cap) {
    uint32_t next = a->cap ? a->cap : 4096u;
    while (next < need) next *= 2u;
    if (next > 0x3fffffffu) return 0;
    /* Values inherited from a parent can already live in this same arena.
       Remember their offset so realloc cannot leave us copying from a
       dangling pointer. */
    uintptr_t base = (uintptr_t)a->data;
    uintptr_t src = (uintptr_t)s;
    int in_same_arena = a->data && src >= base && src < base + a->used;
    uint32_t src_off = in_same_arena ? (uint32_t)(src - base) : 0;
    char *grown = (char *)realloc(a->data, next);
    if (!grown) return 0;
    a->data = grown;
    a->cap = next;
    if (in_same_arena) s = a->data + src_off;
  }
  uint32_t off = a->used;
  memcpy(a->data + off, s, len);
  a->data[off + len] = 0;
  a->used = need;
  return CSS_MAKE_REF(id, off);
}

static CssRef arena_put(int id, const char *s) {
  if (!s || !*s) return 0;
  return arena_put_n(id, s, strlen(s));
}

static const char *css_str(CssRef ref) {
  if (ref == 0) return "";
  CssArena *a = &arenas[CSS_REF_ARENA(ref)];
  uint32_t off = CSS_REF_OFF(ref);
  if (!a->data || off >= a->used) return "";
  return a->data + off;
}

static uint64_t bloom_bit(const char *s, size_t len) {
  uint32_t h1 = 2166136261u;
  uint32_t h2 = 16777619u;
  for (size_t i = 0; i < len; i++) {
    unsigned char c = (unsigned char)s[i];
    h1 ^= c; h1 *= 16777619u;
    h2 = (h2 * 33u) ^ c;
  }
  return (1ull << (h1 & 63u)) | (1ull << (h2 & 63u));
}

static uint64_t compute_class_bloom(const char *list) {
  uint64_t mask = 0;
  const char *p = list;
  while (*p) {
    while (*p && isspace((unsigned char)*p)) p++;
    const char *s = p;
    while (*p && !isspace((unsigned char)*p)) p++;
    if (p > s) mask |= bloom_bit(s, (size_t)(p - s));
  }
  return mask;
}

static int ensure_rule_decl_cap(uint32_t need) {
  if (need <= rule_decl_cap) return 1;
  uint32_t next = rule_decl_cap ? rule_decl_cap : 256u;
  while (next < need) next *= 2u;
  CssDecl *grown = (CssDecl *)realloc(rule_decls, (size_t)next * sizeof(CssDecl));
  if (!grown) return 0;
  rule_decls = grown;
  rule_decl_cap = next;
  return 1;
}

static void trim(char *s) {
  size_t n = strlen(s);
  while (n && isspace((unsigned char)s[n - 1])) s[--n] = 0;
  char *p = s;
  while (*p && isspace((unsigned char)*p)) p++;
  if (p != s) memmove(s, p, strlen(p) + 1);
}

static void to_lower_str(char *s) {
  for (; *s; s++) *s = (char)tolower((unsigned char)*s);
}

static int str_eq_ci(const char *a, const char *b) {
  while (*a && *b) {
    if (tolower((unsigned char)*a) != tolower((unsigned char)*b)) return 0;
    a++; b++;
  }
  return *a == *b;
}

static int str_prefix_ci(const char *s, const char *prefix) {
  while (*prefix) {
    if (tolower((unsigned char)*s) != tolower((unsigned char)*prefix)) return 0;
    s++; prefix++;
  }
  return 1;
}

static int ident_char(char c) {
  return isalnum((unsigned char)c) || c == '-' || c == '_' || c == '|';
}

static const char *skip_space(const char *p) {
  while (*p && isspace((unsigned char)*p)) p++;
  return p;
}

static const char *skip_ws_and_comments(const char *p, const char *end) {
  while (p && (!end || p < end) && *p) {
    if (isspace((unsigned char)*p)) { p++; continue; }
    if (p[0] == '/' && (!end || p + 1 < end) && p[1] == '*') {
      p += 2;
      while ((!end || p + 1 < end) && *p && !(p[0] == '*' && p[1] == '/')) p++;
      if ((!end || p + 1 < end) && p[0] == '*' && p[1] == '/') p += 2;
      else if (end) p = end;
      continue;
    }
    break;
  }
  return p;
}

static int split_space_tokens(const char *value, char tokens[][CSS_MAX_TEXT], int max_tokens) {
  int count = 0;
  const char *p = value;
  while (*p && count < max_tokens) {
    while (*p && isspace((unsigned char)*p)) p++;
    if (!*p) break;
    const char *start = p;
    int depth = 0;
    char quote = 0;
    while (*p) {
      if (quote) {
        if (*p == '\\' && p[1]) { p += 2; continue; }
        if (*p == quote) quote = 0;
      } else if (*p == '"' || *p == '\'') {
        quote = *p;
      } else if (*p == '(') {
        depth++;
      } else if (*p == ')' && depth > 0) {
        depth--;
      } else if (isspace((unsigned char)*p) && depth == 0) {
        break;
      }
      p++;
    }
    size_t len = (size_t)(p - start);
    if (len >= CSS_MAX_TEXT) len = CSS_MAX_TEXT - 1;
    memcpy(tokens[count], start, len);
    tokens[count][len] = 0;
    count++;
  }
  return count;
}

static float parse_media_length(const char *s) {
  char *end = NULL;
  float v = strtof(s, &end);
  if (end == s) return 0.0f;
  while (isspace((unsigned char)*end)) end++;
  if (str_prefix_ci(end, "em") || str_prefix_ci(end, "rem")) return v * 16.0f;
  if (str_prefix_ci(end, "vw")) return v * (viewport_width / 100.0f);
  if (str_prefix_ci(end, "vh")) return v * (viewport_height / 100.0f);
  if (str_prefix_ci(end, "pt")) return v * (96.0f / 72.0f);
  return v;
}

static int media_compare(float a, const char *op, float b) {
  if (!strcmp(op, "<")) return a < b;
  if (!strcmp(op, "<=")) return a <= b;
  if (!strcmp(op, ">")) return a > b;
  if (!strcmp(op, ">=")) return a >= b;
  if (!strcmp(op, "=")) return a == b;
  return 0;
}

static const char *media_flip_op(const char *op) {
  if (!strcmp(op, "<")) return ">";
  if (!strcmp(op, "<=")) return ">=";
  if (!strcmp(op, ">")) return "<";
  if (!strcmp(op, ">=")) return "<=";
  return op;
}

static int media_feature_value(const char *token, float *out) {
  if (str_eq_ci(token, "width")) { *out = viewport_width; return 1; }
  if (str_eq_ci(token, "height")) { *out = viewport_height; return 1; }
  return 0;
}

static int media_op_token(const char *token) {
  return token[0] == '<' || token[0] == '>' || token[0] == '=';
}

/* Range syntax inside one parenthesized group: "width >= 768px",
   "768px <= width <= 1024px". Returns 1 (match), 0 (no match) or -1 when the
   group is not a range expression (e.g. legacy "min-width: 600px"). */
static int media_range_group_matches(const char *group) {
  if (strchr(group, ':')) return -1;
  char tokens[8][32];
  int count = 0;
  const char *p = group;
  while (*p && count < 8) {
    while (isspace((unsigned char)*p)) p++;
    if (!*p) break;
    int ti = 0;
    if (*p == '<' || *p == '>' || *p == '=') {
      tokens[count][ti++] = *p++;
      if (*p == '=') tokens[count][ti++] = *p++;
    } else {
      while (*p && !isspace((unsigned char)*p) && *p != '<' && *p != '>' && *p != '=' && ti < 31) {
        tokens[count][ti++] = *p++;
      }
    }
    tokens[count][ti] = 0;
    if (ti > 0) count++;
  }
  if (count == 3 && media_op_token(tokens[1])) {
    float feature = 0.0f;
    if (media_feature_value(tokens[0], &feature))
      return media_compare(feature, tokens[1], parse_media_length(tokens[2]));
    if (media_feature_value(tokens[2], &feature))
      return media_compare(feature, media_flip_op(tokens[1]), parse_media_length(tokens[0]));
    return 0;
  }
  if (count == 5 && media_op_token(tokens[1]) && media_op_token(tokens[3])) {
    float feature = 0.0f;
    if (!media_feature_value(tokens[2], &feature)) return 0;
    float lo = parse_media_length(tokens[0]);
    float hi = parse_media_length(tokens[4]);
    return media_compare(lo, tokens[1], feature) && media_compare(feature, tokens[3], hi);
  }
  return -1;
}

static int media_query_single(const char *raw_query) {
  char query[CSS_MAX_SELECTOR];
  snprintf(query, sizeof(query), "%s", raw_query);
  to_lower_str(query);
  trim(query);
  int negate = 0;
  if (!strncmp(query, "not ", 4)) {
    negate = 1;
    memmove(query, query + 4, strlen(query + 4) + 1);
    trim(query);
  }
  int matched = 1;
  if (strstr(query, "print") || strstr(query, "speech") || !strcmp(query, "none")) {
    matched = 0;
  } else {
    const char *p;
    if ((p = strstr(query, "min-width")) != NULL) {
      p = strchr(p, ':');
      if (!p || viewport_width < parse_media_length(p + 1)) matched = 0;
    }
    if (matched && (p = strstr(query, "max-width")) != NULL) {
      p = strchr(p, ':');
      if (!p || viewport_width > parse_media_length(p + 1)) matched = 0;
    }
    if (matched && (p = strstr(query, "min-height")) != NULL) {
      p = strchr(p, ':');
      if (!p || viewport_height < parse_media_length(p + 1)) matched = 0;
    }
    if (matched && (p = strstr(query, "max-height")) != NULL) {
      p = strchr(p, ':');
      if (!p || viewport_height > parse_media_length(p + 1)) matched = 0;
    }
    if (matched && (p = strstr(query, "orientation")) != NULL) {
      p = strchr(p, ':');
      if (!p) matched = 0;
      else {
        p = skip_space(p + 1);
        if (!strncmp(p, "landscape", 9) && viewport_width < viewport_height) matched = 0;
        if (!strncmp(p, "portrait", 8) && viewport_height < viewport_width) matched = 0;
      }
    }
    if (matched && (strstr(query, "prefers-color-scheme") || strstr(query, "prefers-reduced-motion"))) {
      matched = 0;
    }
    if (matched) {
      const char *g = query;
      while ((g = strchr(g, '(')) != NULL) {
        const char *close = strchr(g + 1, ')');
        if (!close) break;
        char inner[CSS_MAX_SELECTOR];
        size_t len = (size_t)(close - g - 1);
        if (len >= sizeof(inner)) len = sizeof(inner) - 1;
        memcpy(inner, g + 1, len);
        inner[len] = 0;
        trim(inner);
        if (media_range_group_matches(inner) == 0) { matched = 0; break; }
        g = close + 1;
      }
    }
  }
  return negate ? !matched : matched;
}

static int media_query_matches(const char *query) {
  char buffer[CSS_MAX_SELECTOR];
  snprintf(buffer, sizeof(buffer), "%s", query);
  const char *body = buffer;
  if (str_prefix_ci(body, "@media")) body = skip_space(body + 6);
  int depth = 0;
  char quote = 0;
  char *segment = (char *)body;
  for (char *p = (char *)body;; p++) {
    if (quote) { if (*p == quote) quote = 0; }
    else if (*p == '"' || *p == '\'') quote = *p;
    else if (*p == '(') depth++;
    else if (*p == ')' && depth) depth--;
    if (!*p || (*p == ',' && depth == 0 && !quote)) {
      char end = *p;
      *p = 0;
      trim(segment);
      if (*segment && media_query_single(segment)) return 1;
      if (!end) break;
      segment = p + 1;
    }
  }
  return 0;
}

static int is_supported_property(const char *name) {
  static const char *supported[] = {
    "display", "visibility", "opacity", "box-sizing",
    "width", "height", "min-width", "max-width", "min-height", "max-height", "aspect-ratio",
    "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
    "margin-inline", "margin-inline-start", "margin-inline-end", "margin-block", "margin-block-start", "margin-block-end",
    "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
    "padding-inline", "padding-inline-start", "padding-inline-end", "padding-block", "padding-block-start", "padding-block-end",
    "inset", "inset-inline", "inset-inline-start", "inset-inline-end", "inset-block", "inset-block-start", "inset-block-end",
    "gap", "row-gap", "column-gap",
    "flex", "flex-grow", "flex-shrink", "flex-basis", "flex-direction", "flex-wrap",
    "align-items", "align-self", "justify-content",
    "grid-template-columns", "position", "top", "right", "bottom", "left", "z-index",
    "overflow", "overflow-x", "overflow-y",
    "color", "background", "background-color", "background-image",
    "border", "border-width", "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
    "border-color", "border-top-color", "border-right-color", "border-bottom-color", "border-left-color",
    "border-radius", "outline-width", "outline-color", "box-shadow",
    "transform", "transform-origin",
    "font-size", "font-weight", "font-style", "font-family", "line-height",
    "text-align", "white-space", "text-overflow", "text-decoration", "text-decoration-color",
    "direction", "transition", "transition-property", "transition-duration",
    "transition-timing-function", "transition-delay",
    "cursor", "accent-color"
  };
  if (name[0] == '-' && name[1] == '-') return 1;
  for (size_t i = 0; i < sizeof(supported) / sizeof(supported[0]); i++) {
    if (str_eq_ci(name, supported[i])) return 1;
  }
  return 0;
}

static int supports_query_matches(const char *raw_query) {
  char query[CSS_MAX_SELECTOR];
  snprintf(query, sizeof(query), "%s", raw_query);
  char *p = query;
  if (str_prefix_ci(p, "@supports")) p = (char *)skip_space(p + 9);
  trim(p);
  int negate = 0;
  if (str_prefix_ci(p, "not ") || str_prefix_ci(p, "not(")) {
    negate = 1;
    p += 3;
    while (*p && isspace((unsigned char)*p)) p++;
  }
  int matched = 0;
  if (*p == '(') {
    p++;
    char *colon = strchr(p, ':');
    char *close = strrchr(p, ')');
    if (colon && close && colon < close) {
      *colon = 0;
      char prop[48];
      snprintf(prop, sizeof(prop), "%s", p);
      trim(prop);
      if (is_supported_property(prop)) {
        char val[CSS_MAX_TEXT];
        size_t vl = (size_t)(close - colon - 1);
        if (vl >= sizeof(val)) vl = sizeof(val) - 1;
        memcpy(val, colon + 1, vl);
        val[vl] = 0;
        trim(val);
        if (val[0]) {
          if (str_eq_ci(prop, "display") && (str_eq_ci(val, "grid") || str_eq_ci(val, "table"))) {
            matched = 0;
          } else {
            matched = 1;
          }
        }
      }
    }
  }
  return negate ? !matched : matched;
}

static const char *matching_brace(const char *open) {
  int depth = 1;
  char quote = 0;
  for (const char *p = open + 1; *p; p++) {
    if (quote) {
      if (*p == '\\' && p[1]) { p++; continue; }
      if (*p == quote) quote = 0;
    } else if (*p == '"' || *p == '\'') {
      quote = *p;
    } else if (*p == '/' && p[1] == '*') {
      p += 2;
      while (*p && !(p[0] == '*' && p[1] == '/')) p++;
      if (!*p) return NULL;
      p++;
    } else if (*p == '{') {
      depth++;
    } else if (*p == '}' && --depth == 0) {
      return p;
    }
  }
  return NULL;
}

static int strip_important(char *value) {
  size_t len = strlen(value);
  while (len && isspace((unsigned char)value[len - 1])) value[--len] = 0;
  if (len < 10) return 0;
  const char *tail = value + len - 9;
  if (!str_eq_ci(tail, "important")) return 0;
  const char *bang = tail;
  while (bang > value && isspace((unsigned char)bang[-1])) bang--;
  if (bang > value && bang[-1] == '!') {
    value[bang - 1 - value] = 0;
    trim(value);
    return 1;
  }
  return 0;
}

static int is_border_style_keyword(const char *v) {
  static const char *styles[] = {
    "solid", "dashed", "dotted", "double", "none", "hidden",
    "groove", "ridge", "inset", "outset"
  };
  for (size_t i = 0; i < sizeof(styles) / sizeof(styles[0]); i++) {
    if (str_eq_ci(v, styles[i])) return 1;
  }
  return 0;
}

static void emit_decl(int arena_id, CssDecl *out, int *count, int cap, const char *name, const char *value, int important) {
  if (*count >= cap || !name[0] || !value[0]) return;
  out[*count].name = arena_put(arena_id, name);
  out[*count].value = arena_put(arena_id, value);
  out[*count].important = (unsigned char)(important ? 1 : 0);
  (*count)++;
}

static int parse_decls(int arena_id, const char *begin, const char *end, CssDecl *out, int cap) {
  int count = 0;
  const char *p = begin;
  while (p < end && count < cap) {
    while (p < end) {
      p = skip_ws_and_comments(p, end);
      if (p < end && *p == ';') { p++; continue; }
      break;
    }
    if (p >= end) break;
    const char *name = p;
    while (p < end && ident_char(*p)) p++;
    if (p == name) {
      while (p < end && *p != ';') p++;
      continue;
    }
    size_t nl = (size_t)(p - name);
    if (nl >= 48) nl = 47;
    char key[48];
    memcpy(key, name, nl);
    key[nl] = 0;
    if (!(key[0] == '-' && key[1] == '-')) to_lower_str(key);

    p = skip_ws_and_comments(p, end);
    if (p >= end || *p != ':') {
      while (p < end && *p != ';') p++;
      continue;
    }
    p++;
    p = skip_ws_and_comments(p, end);

    char value[CSS_MAX_TEXT];
    size_t vi = 0;
    int depth = 0;
    char quote = 0;
    while (p < end) {
      if (quote) {
        if (*p == '\\' && p + 1 < end) {
          if (vi + 2 < sizeof(value)) { value[vi++] = *p++; value[vi++] = *p++; }
          else p += 2;
          continue;
        }
        if (*p == quote) quote = 0;
        if (vi + 1 < sizeof(value)) value[vi++] = *p;
        p++;
        continue;
      }
      if (p[0] == '/' && p + 1 < end && p[1] == '*') {
        p += 2;
        while (p + 1 < end && !(p[0] == '*' && p[1] == '/')) p++;
        p = (p + 1 < end) ? p + 2 : end;
        if (vi > 0 && vi + 1 < sizeof(value) && !isspace((unsigned char)value[vi - 1])) value[vi++] = ' ';
        continue;
      }
      if (*p == '"' || *p == '\'') quote = *p;
      else if (*p == '(') depth++;
      else if (*p == ')' && depth) depth--;
      else if (*p == ';' && !depth) break;
      if (vi + 1 < sizeof(value)) value[vi++] = *p;
      p++;
    }
    value[vi] = 0;
    trim(value);
    int important = strip_important(value);

    if (key[0] && value[0]) {
      if (!strcmp(key, "gap") && count + 2 <= cap) {
        char tokens[2][CSS_MAX_TEXT];
        int tc = split_space_tokens(value, tokens, 2);
        if (tc > 0) {
          emit_decl(arena_id, out, &count, cap, "row-gap", tokens[0], important);
          emit_decl(arena_id, out, &count, cap, "column-gap", tc > 1 ? tokens[1] : tokens[0], important);
        }
      } else if (!strcmp(key, "overflow") && count + 3 <= cap) {
        char tokens[2][CSS_MAX_TEXT];
        int tc = split_space_tokens(value, tokens, 2);
        if (tc > 0) {
          emit_decl(arena_id, out, &count, cap, "overflow", value, important);
          emit_decl(arena_id, out, &count, cap, "overflow-x", tokens[0], important);
          emit_decl(arena_id, out, &count, cap, "overflow-y", tc > 1 ? tokens[1] : tokens[0], important);
        }
      } else if (!strcmp(key, "flex") && count + 3 <= cap) {
        char tokens[3][CSS_MAX_TEXT];
        int tc = split_space_tokens(value, tokens, 3);
        if (tc > 0) {
          const char *grow = tokens[0], *shrink = "1", *basis = "0%";
          if (str_eq_ci(grow, "none")) { grow = "0"; shrink = "0"; basis = "auto"; }
          else if (str_eq_ci(grow, "auto")) { grow = "1"; shrink = "1"; basis = "auto"; }
          else if (str_eq_ci(grow, "initial")) { grow = "0"; shrink = "1"; basis = "auto"; }
          else if (tc > 1) {
            char *num_end = NULL;
            strtof(tokens[1], &num_end);
            if (num_end != tokens[1] && !*num_end) {
              shrink = tokens[1];
              if (tc > 2) basis = tokens[2];
            } else {
              basis = tokens[1];
            }
            if (tc > 2) basis = tokens[2];
          }
          emit_decl(arena_id, out, &count, cap, "flex", grow, important);
          emit_decl(arena_id, out, &count, cap, "flex-shrink", shrink, important);
          emit_decl(arena_id, out, &count, cap, "flex-basis", basis, important);
        }
      } else if (!strcmp(key, "border") && count + 2 <= cap) {
        char tokens[3][CSS_MAX_TEXT];
        int tc = split_space_tokens(value, tokens, 3);
        const char *width = "1px", *color = NULL;
        for (int ti = 0; ti < tc; ti++) {
          const char *vtoken = tokens[ti];
          if (is_border_style_keyword(vtoken)) continue;
          if (vtoken[0] == '#' || str_prefix_ci(vtoken, "rgb(") || str_prefix_ci(vtoken, "rgba(") ||
              str_prefix_ci(vtoken, "hsl(") || str_prefix_ci(vtoken, "hsla(") ||
              str_prefix_ci(vtoken, "hwb(") || str_prefix_ci(vtoken, "var(") ||
              isalpha((unsigned char)vtoken[0])) {
            color = vtoken;
          } else if (isdigit((unsigned char)vtoken[0]) || vtoken[0] == '-' || vtoken[0] == '.') {
            width = vtoken;
          }
        }
        emit_decl(arena_id, out, &count, cap, "border-width", width, important);
        if (color) emit_decl(arena_id, out, &count, cap, "border-color", color, important);
      } else if (!strcmp(key, "border-width") && count + 5 <= cap) {
        char tokens[4][CSS_MAX_TEXT];
        int tc = split_space_tokens(value, tokens, 4);
        if (tc >= 1) {
          const char *vtop = tokens[0];
          const char *vright = tc > 1 ? tokens[1] : tokens[0];
          const char *vbottom = tc > 2 ? tokens[2] : tokens[0];
          const char *vleft = tc > 3 ? tokens[3] : vright;
          const char *sides[4] = { vtop, vright, vbottom, vleft };
          const char *names[4] = { "border-top-width", "border-right-width", "border-bottom-width", "border-left-width" };
          emit_decl(arena_id, out, &count, cap, "border-width", value, important);
          for (int side = 0; side < 4 && count < cap; side++) {
            emit_decl(arena_id, out, &count, cap, names[side], sides[side], important);
          }
        }
      } else if ((!strcmp(key, "padding") || !strcmp(key, "margin")) && count + 5 <= cap) {
        char tokens[4][CSS_MAX_TEXT];
        int tc = split_space_tokens(value, tokens, 4);
        if (tc >= 1) {
          const char *vtop = tokens[0];
          const char *vright = tc > 1 ? tokens[1] : tokens[0];
          const char *vbottom = tc > 2 ? tokens[2] : tokens[0];
          const char *vleft = tc > 3 ? tokens[3] : vright;
          const char *sides[4] = { vtop, vright, vbottom, vleft };
          const char *suffixes[4] = { "-top", "-right", "-bottom", "-left" };
          emit_decl(arena_id, out, &count, cap, key, value, important);
          for (int side = 0; side < 4 && count < cap; side++) {
            char side_name[48];
            snprintf(side_name, sizeof(side_name), "%s%s", key, suffixes[side]);
            emit_decl(arena_id, out, &count, cap, side_name, sides[side], important);
          }
        }
      } else if (!strcmp(key, "inset") && count + 5 <= cap) {
        char tokens[4][CSS_MAX_TEXT];
        int tc = split_space_tokens(value, tokens, 4);
        if (tc >= 1) {
          const char *vtop = tokens[0];
          const char *vright = tc > 1 ? tokens[1] : tokens[0];
          const char *vbottom = tc > 2 ? tokens[2] : tokens[0];
          const char *vleft = tc > 3 ? tokens[3] : vright;
          const char *sides[4] = { vtop, vright, vbottom, vleft };
          const char *names[4] = { "top", "right", "bottom", "left" };
          emit_decl(arena_id, out, &count, cap, "inset", value, important);
          for (int side = 0; side < 4 && count < cap; side++) {
            emit_decl(arena_id, out, &count, cap, names[side], sides[side], important);
          }
        }
      } else if ((!strcmp(key, "margin-inline") || !strcmp(key, "margin-block") ||
                  !strcmp(key, "padding-inline") || !strcmp(key, "padding-block") ||
                  !strcmp(key, "inset-inline") || !strcmp(key, "inset-block")) && count + 3 <= cap) {
        char tokens[2][CSS_MAX_TEXT];
        int tc = split_space_tokens(value, tokens, 2);
        if (tc >= 1) {
          char start_name[64], end_name[64];
          snprintf(start_name, sizeof(start_name), "%s-start", key);
          snprintf(end_name, sizeof(end_name), "%s-end", key);
          emit_decl(arena_id, out, &count, cap, key, value, important);
          emit_decl(arena_id, out, &count, cap, start_name, tokens[0], important);
          emit_decl(arena_id, out, &count, cap, end_name, tc > 1 ? tokens[1] : tokens[0], important);
        }
      } else {
        emit_decl(arena_id, out, &count, cap, key, value, important);
      }
    }
    if (p < end) p++;
  }
  return count;
}

static int specificity_of(const char *s);

static int max_list_specificity(const char *list) {
  char buf[CSS_MAX_SELECTOR];
  snprintf(buf, sizeof(buf), "%s", list);
  int best = 0, parens = 0, brackets = 0;
  char quote = 0;
  char *seg = buf;
  for (char *p = buf;; p++) {
    if (quote) { if (*p == quote) quote = 0; }
    else if (*p == '"' || *p == '\'') quote = *p;
    else if (*p == '(') parens++;
    else if (*p == ')' && parens > 0) parens--;
    else if (*p == '[') brackets++;
    else if (*p == ']' && brackets > 0) brackets--;
    if (!*p || (*p == ',' && parens == 0 && brackets == 0 && !quote)) {
      char saved = *p;
      *p = 0;
      trim(seg);
      if (*seg) {
        int sp = specificity_of(seg);
        if (sp > best) best = sp;
      }
      if (!saved) break;
      seg = p + 1;
    }
  }
  return best;
}

static int specificity_of(const char *s) {
  int ids = 0, cls = 0, tags = 0;
  for (const char *p = s; *p; p++) {
    if (*p == '[') {
      cls++;
      p++;
      char quote = 0;
      while (*p) {
        if (quote) { if (*p == quote) quote = 0; }
        else if (*p == '"' || *p == '\'') quote = *p;
        else if (*p == ']') break;
        p++;
      }
      if (!*p) break;
      continue;
    }
    if (*p == '#') {
      ids++;
    } else if (*p == '.') {
      cls++;
    } else if (*p == ':') {
      if (p[1] == ':') {
        tags++;
        p += 2;
        while (*p && ident_char(*p)) p++;
        p--;
        continue;
      }
      const char *name = p + 1;
      const char *q = name;
      while (*q && ident_char(*q)) q++;
      size_t nlen = (size_t)(q - name);
      if (*q == '(') {
        const char *arg = q + 1;
        int depth = 1;
        const char *r = arg;
        while (*r && depth) {
          if (*r == '(') depth++;
          else if (*r == ')') depth--;
          if (depth) r++;
        }
        size_t alen = (size_t)(r - arg);
        char inner[CSS_MAX_SELECTOR];
        if (alen >= sizeof(inner)) alen = sizeof(inner) - 1;
        memcpy(inner, arg, alen);
        inner[alen] = 0;
        if (nlen == 5 && !strncmp(name, "where", 5)) {
          /* zero specificity */
        } else if ((nlen == 2 && !strncmp(name, "is", 2)) || (nlen == 3 && !strncmp(name, "not", 3))) {
          int inner_sp = max_list_specificity(inner);
          ids += inner_sp / 10000;
          cls += (inner_sp / 100) % 100;
          tags += inner_sp % 100;
        } else {
          cls++;
        }
        p = (*r == ')') ? r : r - 1;
      } else {
        cls++;
        p = q - 1;
      }
    } else if ((p == s || strchr(" >+~", p[-1])) && isalpha((unsigned char)*p)) {
      tags++;
    }
  }
  return ids * 10000 + cls * 100 + tags;
}

static void extract_rule_keys(CssRule *r, const char *sel) {
  r->class_bloom = 0;
  r->key_class = 0;
  r->key_id = 0;
  r->key_tag = 0;
  r->flags = 0;
  /* Find start of rightmost compound selector (ignoring (), [], quotes) */
  const char *right = sel;
  int parens = 0, brackets = 0;
  char quote = 0;
  for (const char *p = sel; *p; p++) {
    if (quote) { if (*p == quote) quote = 0; continue; }
    if (*p == '"' || *p == '\'') { quote = *p; continue; }
    if (*p == '(') parens++;
    else if (*p == ')' && parens > 0) parens--;
    else if (*p == '[') brackets++;
    else if (*p == ']' && brackets > 0) brackets--;
    else if (!parens && !brackets && (*p == '>' || *p == '+' || *p == '~' || isspace((unsigned char)*p))) {
      const char *q = p + 1;
      while (*q && isspace((unsigned char)*q)) q++;
      if (*q) right = q;
    }
  }
  int is_single = (right == sel);
  const char *p = right;
  int has_extra = 0;
  if (*p == '*') { has_extra = 1; p++; }
  else if (isalpha((unsigned char)*p)) {
    const char *st = p;
    while (ident_char(*p)) p++;
    if (p > st) r->key_tag = arena_put_n(CSS_ARENA_RULE, st, (size_t)(p - st));
  }
  while (*p) {
    if (*p == '.') {
      p++;
      const char *st = p;
      while (ident_char(*p)) p++;
      if (p > st) {
        r->class_bloom |= bloom_bit(st, (size_t)(p - st));
        if (!r->key_class) r->key_class = arena_put_n(CSS_ARENA_RULE, st, (size_t)(p - st));
        else has_extra = 1;
      }
    } else if (*p == '#') {
      p++;
      const char *st = p;
      while (ident_char(*p)) p++;
      if (p > st) {
        if (!r->key_id) r->key_id = arena_put_n(CSS_ARENA_RULE, st, (size_t)(p - st));
        else has_extra = 1;
      }
    } else if (*p == '[') {
      has_extra = 1;
      p++;
      while (*p && *p != ']') p++;
      if (*p == ']') p++;
    } else if (*p == ':') {
      has_extra = 1;
      p++;
      while (*p && ident_char(*p)) p++;
      if (*p == '(') {
        int d = 1; p++;
        while (*p && d) { if (*p == '(') d++; else if (*p == ')') d--; p++; }
      }
    } else {
      has_extra = 1;
      p++;
    }
  }
  if (is_single && !has_extra) {
    if (r->key_class && !r->key_id && !r->key_tag) r->flags = CSS_RULE_SIMPLE_CLASS;
    else if (r->key_id && !r->key_class && !r->key_tag) r->flags = CSS_RULE_SIMPLE_ID;
    else if (r->key_tag && !r->key_class && !r->key_id) r->flags = CSS_RULE_SIMPLE_TAG;
  }
}

HOLLOW_EXPORT void hollow_css_clear_stylesheets(void) {
  rule_count = 0;
  rule_decl_count = 0;
  source_order = 0;
  diagnostics[0] = 0;
  arena_reset(CSS_ARENA_RULE);
}

HOLLOW_EXPORT void hollow_css_reset_tree(void) {
  node_count = 0;
  diagnostics[0] = 0;
  arena_reset(CSS_ARENA_NODE);
  arena_reset(CSS_ARENA_COMPUTE);
}

HOLLOW_EXPORT void hollow_css_reset(void) {
  hollow_css_clear_stylesheets();
  hollow_css_reset_tree();
}

HOLLOW_EXPORT int hollow_css_add_stylesheet(const char *source) {
  if (!source) return 0;
  const char *p = source;
  int added = 0;
  while (*p && rule_count < CSS_MAX_RULES) {
    p = skip_ws_and_comments(p, NULL);
    if (!*p) break;
    if (*p == '@') {
      const char *semi = strchr(p, ';');
      const char *brace = strchr(p, '{');
      if (semi && (!brace || semi < brace)) { p = semi + 1; continue; }
    }
    const char *open = strchr(p, '{');
    if (!open) break;
    const char *close = matching_brace(open);
    if (!close) { strcpy(diagnostics, "Unterminated CSS rule block"); break; }
    size_t sl = (size_t)(open - p);
    if (sl >= CSS_MAX_SELECTOR) sl = CSS_MAX_SELECTOR - 1;
    char selector[CSS_MAX_SELECTOR];
    memcpy(selector, p, sl);
    selector[sl] = 0;
    trim(selector);
    if (selector[0] == '@') {
      int should_enter = 0;
      if (str_prefix_ci(selector, "@layer")) should_enter = 1;
      else if (str_prefix_ci(selector, "@media")) should_enter = media_query_matches(selector);
      else if (str_prefix_ci(selector, "@supports")) should_enter = supports_query_matches(selector);
      if (should_enter) {
        size_t block_len = (size_t)(close - open - 1);
        char *block = (char *)malloc(block_len + 1);
        if (block) {
          memcpy(block, open + 1, block_len);
          block[block_len] = 0;
          added += hollow_css_add_stylesheet(block);
          free(block);
        } else {
          strcpy(diagnostics, "Unable to allocate CSS at-rule buffer");
        }
      }
      p = close + 1;
      continue;
    }
    if (selector[0]) {
      CssDecl tmp_decls[CSS_MAX_DECLS];
      int dc = parse_decls(CSS_ARENA_RULE, open + 1, close, tmp_decls, CSS_MAX_DECLS);
      if (dc > 0) {
        char *segment = selector;
        int nesting = 0;
        char quote = 0;
        uint32_t decl_start = rule_decl_count;
        if (!ensure_rule_decl_cap(rule_decl_count + (uint32_t)dc)) {
          strcpy(diagnostics, "Out of memory allocating CSS declarations");
          break;
        }
        memcpy(rule_decls + decl_start, tmp_decls, (size_t)dc * sizeof(CssDecl));
        rule_decl_count += (uint32_t)dc;
        for (char *q = selector;; q++) {
          if (quote) { if (*q == quote) quote = 0; }
          else if (*q == '"' || *q == '\'') quote = *q;
          else if (*q == '(' || *q == '[') nesting++;
          else if ((*q == ')' || *q == ']') && nesting > 0) nesting--;
          if (!*q || (*q == ',' && nesting == 0 && !quote)) {
            char saved = *q;
            *q = 0;
            trim(segment);
            if (segment[0] && rule_count < CSS_MAX_RULES) {
              CssRule *r = &rules[rule_count];
              memset(r, 0, sizeof(*r));
              r->selector = arena_put(CSS_ARENA_RULE, segment);
              r->decl_start = decl_start;
              r->decl_count = (unsigned char)dc;
              r->specificity = specificity_of(segment);
              r->order = source_order++;
              extract_rule_keys(r, segment);
              rule_count++;
              added++;
            }
            if (!saved) break;
            segment = q + 1;
          }
        }
      }
    }
    p = close + 1;
  }
  if (rule_count >= CSS_MAX_RULES) strcpy(diagnostics, "CSS rule capacity reached");
  return added;
}

HOLLOW_EXPORT void hollow_css_set_viewport(float width, float height) {
  viewport_width = width > 0 ? width : 0;
  viewport_height = height > 0 ? height : 0;
}

HOLLOW_EXPORT int hollow_css_begin_tree(int count) {
  if (count < 0) { strcpy(diagnostics, "Render tree node count invalid"); return 0; }
  arena_reset(CSS_ARENA_NODE);
  arena_reset(CSS_ARENA_COMPUTE);
  if (count > node_cap) {
    int next_cap = node_cap > 0 ? node_cap : 128;
    while (next_cap < count) next_cap *= 2;
    CssNode *grown = (CssNode *)realloc(nodes, (size_t)next_cap * sizeof(CssNode));
    if (!grown) { strcpy(diagnostics, "Out of memory allocating native CSS nodes"); return 0; }
    nodes = grown;
    node_cap = next_cap;
  }
  node_count = count;
  if (count > 0) memset(nodes, 0, (size_t)count * sizeof(CssNode));
  return 1;
}

HOLLOW_EXPORT int hollow_css_set_node(int index, int parent, const char *tag, const char *id, const char *classes, const char *inline_style) {
  if (index < 0 || index >= node_count || parent >= index || parent < -1) return 0;
  CssNode *n = &nodes[index];
  n->parent = parent;
  n->tag = arena_put(CSS_ARENA_NODE, tag);
  n->id = arena_put(CSS_ARENA_NODE, id);
  n->classes = arena_put(CSS_ARENA_NODE, classes);
  n->class_bloom = (classes && *classes) ? compute_class_bloom(classes) : 0;
  n->inline_style = arena_put(CSS_ARENA_NODE, inline_style);
  n->has_text = 0;
  return 1;
}

HOLLOW_EXPORT int hollow_css_set_text_content(int index, int has_text) {
  if (index < 0 || index >= node_count) return 0;
  nodes[index].has_text = has_text ? 1 : 0;
  return 1;
}

HOLLOW_EXPORT int hollow_css_set_attribute(int index, const char *name, const char *value) {
  if (index < 0 || index >= node_count || !name || !value) return 0;
  CssNode *n = &nodes[index];
  char normalized[48];
  snprintf(normalized, sizeof(normalized), "%s", name);
  to_lower_str(normalized);
  for (int i = 0; i < n->attribute_count; i++) {
    if (!strcmp(css_str(n->attributes[i].name), normalized)) {
      n->attributes[i].value = arena_put(CSS_ARENA_NODE, value);
      return 1;
    }
  }
  if (n->attribute_count >= CSS_MAX_ATTRIBUTES) return 0;
  CssAttribute *a = &n->attributes[n->attribute_count++];
  a->name = arena_put(CSS_ARENA_NODE, normalized);
  a->value = arena_put(CSS_ARENA_NODE, value);
  return 1;
}

static int has_class(const char *list, const char *name) {
  if (!list || !*list || !name || !*name) return 0;
  size_t n = strlen(name);
  const char *p = list;
  while (*p) {
    while (*p && isspace((unsigned char)*p)) p++;
    const char *s = p;
    while (*p && !isspace((unsigned char)*p)) p++;
    if ((size_t)(p - s) == n && !strncmp(s, name, n)) return 1;
  }
  return 0;
}

static const char *get_attribute(const CssNode *n, const char *name) {
  for (int i = 0; i < n->attribute_count; i++) {
    if (!strcmp(css_str(n->attributes[i].name), name)) return css_str(n->attributes[i].value);
  }
  return NULL;
}

static int matches_an_plus_b(const char *raw, int ordinal) {
  char expr[64];
  snprintf(expr, sizeof(expr), "%s", raw);
  to_lower_str(expr);
  trim(expr);
  if (!strcmp(expr, "odd")) return (ordinal % 2) == 1;
  if (!strcmp(expr, "even")) return (ordinal % 2) == 0;
  char *nptr = strchr(expr, 'n');
  if (!nptr) {
    char *end = NULL;
    long exact = strtol(expr, &end, 10);
    if (end == expr || *skip_space(end) != 0) return 0;
    return exact > 0 && ordinal == (int)exact;
  }
  int a = 1;
  if (nptr == expr || (nptr == expr + 1 && expr[0] == '+')) a = 1;
  else if (nptr == expr + 1 && expr[0] == '-') a = -1;
  else {
    char abuf[32];
    size_t alen = (size_t)(nptr - expr);
    if (alen >= sizeof(abuf)) return 0;
    memcpy(abuf, expr, alen);
    abuf[alen] = 0;
    trim(abuf);
    char *end = NULL;
    a = (int)strtol(abuf, &end, 10);
    if (end == abuf || *skip_space(end) != 0) return 0;
  }
  int b = 0;
  const char *rest = skip_space(nptr + 1);
  if (*rest) {
    int sign = 1;
    if (*rest == '+') { sign = 1; rest = skip_space(rest + 1); }
    else if (*rest == '-') { sign = -1; rest = skip_space(rest + 1); }
    else return 0;
    char *end = NULL;
    long bval = strtol(rest, &end, 10);
    if (end == rest || *skip_space(end) != 0) return 0;
    b = sign * (int)bval;
  }
  if (a == 0) return b > 0 && ordinal == b;
  int diff = ordinal - b;
  if (diff % a != 0) return 0;
  return (diff / a) >= 0;
}

static int match_selector(const char *selector, int ni);

static int match_selector_list(const char *list, int ni) {
  char buf[CSS_MAX_SELECTOR];
  snprintf(buf, sizeof(buf), "%s", list);
  int parens = 0, brackets = 0;
  char quote = 0;
  char *seg = buf;
  for (char *p = buf;; p++) {
    if (quote) { if (*p == quote) quote = 0; }
    else if (*p == '"' || *p == '\'') quote = *p;
    else if (*p == '(') parens++;
    else if (*p == ')' && parens > 0) parens--;
    else if (*p == '[') brackets++;
    else if (*p == ']' && brackets > 0) brackets--;
    if (!*p || (*p == ',' && parens == 0 && brackets == 0 && !quote)) {
      char saved = *p;
      *p = 0;
      trim(seg);
      if (*seg && match_selector(seg, ni)) return 1;
      if (!saved) break;
      seg = p + 1;
    }
  }
  return 0;
}

static int match_compound(const char *s, size_t len, const CssNode *n) {
  char token[CSS_MAX_SELECTOR];
  if (len >= sizeof(token)) return 0;
  memcpy(token, s, len);
  token[len] = 0;
  const char *p = token;
  int index = (int)(n - nodes);
  if (*p == '*') {
    p++;
  } else if (isalpha((unsigned char)*p)) {
    char t[48];
    int i = 0;
    while (ident_char(*p) && i < 47) t[i++] = *p++;
    t[i] = 0;
    if (strcmp(t, css_str(n->tag))) return 0;
  }
  while (*p) {
    char marker = *p++;
    char name[96];
    int i = 0;
    if (marker == '[') {
      const char *close = strchr(p, ']');
      if (!close) return 0;
      char expression[160];
      size_t alen = (size_t)(close - p);
      if (alen >= sizeof(expression)) return 0;
      memcpy(expression, p, alen);
      expression[alen] = 0;
      p = close + 1;
      trim(expression);
      char *equals = strchr(expression, '=');
      if (!equals) {
        to_lower_str(expression);
        if (!get_attribute(n, expression)) return 0;
        continue;
      }
      char operation = '=';
      if (equals > expression && strchr("~|^$*", equals[-1])) {
        operation = equals[-1];
        equals[-1] = 0;
      }
      *equals = 0;
      char *attribute_name = expression;
      char *expected = equals + 1;
      trim(attribute_name);
      trim(expected);
      to_lower_str(attribute_name);
      int case_insensitive = 0;
      size_t vl = strlen(expected);
      if (vl >= 2 && (expected[vl - 1] == 'i' || expected[vl - 1] == 'I') && isspace((unsigned char)expected[vl - 2])) {
        case_insensitive = 1;
        expected[vl - 1] = 0;
        trim(expected);
        vl = strlen(expected);
      }
      if (vl >= 2 && ((expected[0] == '"' && expected[vl - 1] == '"') || (expected[0] == '\'' && expected[vl - 1] == '\''))) {
        expected[vl - 1] = 0;
        expected++;
      }
      const char *actual = get_attribute(n, attribute_name);
      if (!actual) return 0;
      char actual_buf[96], expected_buf[96];
      const char *a_cmp = actual;
      const char *e_cmp = expected;
      if (case_insensitive) {
        snprintf(actual_buf, sizeof(actual_buf), "%s", actual);
        snprintf(expected_buf, sizeof(expected_buf), "%s", expected);
        to_lower_str(actual_buf);
        to_lower_str(expected_buf);
        a_cmp = actual_buf;
        e_cmp = expected_buf;
      }
      if (operation == '=') { if (strcmp(a_cmp, e_cmp)) return 0; }
      else if (operation == '^') { if (strncmp(a_cmp, e_cmp, strlen(e_cmp))) return 0; }
      else if (operation == '$') {
        size_t el = strlen(e_cmp), al = strlen(a_cmp);
        if (al < el || strcmp(a_cmp + al - el, e_cmp)) return 0;
      } else if (operation == '*') { if (!strstr(a_cmp, e_cmp)) return 0; }
      else if (operation == '|') {
        size_t el = strlen(e_cmp);
        if (strncmp(a_cmp, e_cmp, el) || (a_cmp[el] && a_cmp[el] != '-')) return 0;
      } else if (operation == '~') {
        int found = 0;
        const char *word = a_cmp;
        size_t el = strlen(e_cmp);
        while (*word) {
          while (isspace((unsigned char)*word)) word++;
          const char *wordStart = word;
          while (*word && !isspace((unsigned char)*word)) word++;
          if ((size_t)(word - wordStart) == el && !strncmp(wordStart, e_cmp, el)) { found = 1; break; }
        }
        if (!found) return 0;
      }
      continue;
    }
    if (marker == ':') {
      while (*p && ident_char(*p)) { if (i < 95) name[i++] = *p; p++; }
      name[i] = 0;
      if (!i) return 0;
      to_lower_str(name);
      if (*p == '(') {
        p++;
        const char *arg = p;
        int depth = 1;
        while (*p && depth) {
          if (*p == '(') depth++;
          else if (*p == ')') depth--;
          if (depth) p++;
        }
        size_t alen = (size_t)(p - arg);
        if (*p == ')') p++;
        char argument[CSS_MAX_SELECTOR];
        if (alen >= sizeof(argument)) alen = sizeof(argument) - 1;
        memcpy(argument, arg, alen);
        argument[alen] = 0;
        trim(argument);
        if (!strcmp(name, "nth-child")) {
          int ordinal = 1;
          for (int k = 0; k < index; k++) if (nodes[k].parent == n->parent) ordinal++;
          if (!matches_an_plus_b(argument, ordinal)) return 0;
        } else if (!strcmp(name, "nth-last-child")) {
          int ordinal = 1;
          for (int k = index + 1; k < node_count; k++) if (nodes[k].parent == n->parent) ordinal++;
          if (!matches_an_plus_b(argument, ordinal)) return 0;
        } else if (!strcmp(name, "not")) {
          if (match_selector_list(argument, index)) return 0;
        } else if (!strcmp(name, "is") || !strcmp(name, "where")) {
          if (!match_selector_list(argument, index)) return 0;
        } else {
          return 0;
        }
      } else if (!strcmp(name, "root")) {
        if (n->parent >= 0) return 0;
      } else if (!strcmp(name, "first-child") || !strcmp(name, "last-child") || !strcmp(name, "only-child")) {
        int first = 1, last = 1;
        for (int k = 0; k < node_count; k++) {
          if (nodes[k].parent == n->parent && k != index) {
            if (k < index) first = 0;
            if (k > index) last = 0;
          }
        }
        if (!strcmp(name, "first-child") && !first) return 0;
        if (!strcmp(name, "last-child") && !last) return 0;
        if (!strcmp(name, "only-child") && (!first || !last)) return 0;
      } else if (!strcmp(name, "first-of-type") || !strcmp(name, "last-of-type") || !strcmp(name, "only-of-type")) {
        int first = 1, last = 1;
        const char *my_tag = css_str(n->tag);
        for (int k = 0; k < node_count; k++) {
          if (nodes[k].parent == n->parent && k != index && !strcmp(css_str(nodes[k].tag), my_tag)) {
            if (k < index) first = 0;
            if (k > index) last = 0;
          }
        }
        if (!strcmp(name, "first-of-type") && !first) return 0;
        if (!strcmp(name, "last-of-type") && !last) return 0;
        if (!strcmp(name, "only-of-type") && (!first || !last)) return 0;
      } else if (!strcmp(name, "disabled")) { if (!get_attribute(n, "disabled")) return 0; }
      else if (!strcmp(name, "enabled")) { if (get_attribute(n, "disabled")) return 0; }
      else if (!strcmp(name, "checked")) { if (!get_attribute(n, "checked") && !get_attribute(n, "selected")) return 0; }
      else if (!strcmp(name, "required")) { if (!get_attribute(n, "required")) return 0; }
      else if (!strcmp(name, "optional")) { if (get_attribute(n, "required")) return 0; }
      else if (!strcmp(name, "link") || !strcmp(name, "any-link")) { if (!get_attribute(n, "href")) return 0; }
      else if (!strcmp(name, "hover")) { if (!get_attribute(n, "data-hollow-hover")) return 0; }
      else if (!strcmp(name, "active")) { if (!get_attribute(n, "data-hollow-active")) return 0; }
      else if (!strcmp(name, "focus") || !strcmp(name, "focus-visible")) { if (!get_attribute(n, "data-hollow-focus")) return 0; }
      else if (!strcmp(name, "empty")) {
        if (n->has_text) return 0;
        for (int k = 0; k < node_count; k++) if (nodes[k].parent == index) return 0;
      } else {
        return 0;
      }
      continue;
    }
    while (*p && ident_char(*p)) { if (i < 95) name[i++] = *p; p++; }
    name[i] = 0;
    if (!i) return 0;
    if (marker == '#' && strcmp(css_str(n->id), name)) return 0;
    if (marker == '.' && !has_class(css_str(n->classes), name)) return 0;
    if (marker != '#' && marker != '.') return 0;
  }
  return 1;
}

static int match_selector(const char *selector, int ni) {
  char s[CSS_MAX_SELECTOR];
  size_t selector_len = strlen(selector);
  if (selector_len >= sizeof(s)) selector_len = sizeof(s) - 1;
  memcpy(s, selector, selector_len);
  s[selector_len] = 0;
  trim(s);
  char *parts[16];
  char combinators[16];
  int count = 0;
  char *p = s;
  while (*p && count < 16) {
    while (isspace((unsigned char)*p)) p++;
    if (!*p) break;
    parts[count] = p;
    int parens = 0, brackets = 0;
    char quote = 0;
    while (*p) {
      if (quote) { if (*p == quote) quote = 0; p++; continue; }
      if (*p == '"' || *p == '\'') { quote = *p; p++; continue; }
      if (*p == '(') parens++;
      else if (*p == ')' && parens) parens--;
      else if (*p == '[') brackets++;
      else if (*p == ']' && brackets) brackets--;
      if (!parens && !brackets && (*p == '>' || *p == '+' || *p == '~' || isspace((unsigned char)*p))) break;
      p++;
    }
    char end = *p;
    if (*p) *p++ = 0;
    combinators[count] = 0;
    while (isspace((unsigned char)*p)) p++;
    if (*p == '>' || *p == '+' || *p == '~') { combinators[count] = *p; p++; }
    else if (end && *p) combinators[count] = ' ';
    count++;
  }
  if (!count || !match_compound(parts[count - 1], strlen(parts[count - 1]), &nodes[ni])) return 0;
  int current = ni;
  for (int i = count - 2; i >= 0; i--) {
    int parent = nodes[current].parent;
    if (combinators[i] == '>') {
      if (parent < 0 || !match_compound(parts[i], strlen(parts[i]), &nodes[parent])) return 0;
      current = parent;
    } else if (combinators[i] == '+' || combinators[i] == '~') {
      int previous = -1;
      for (int k = current - 1; k >= 0; k--) {
        if (nodes[k].parent == parent) {
          previous = k;
          if (combinators[i] == '+') break;
          if (match_compound(parts[i], strlen(parts[i]), &nodes[k])) {
            current = k;
            previous = -2;
            break;
          }
        }
      }
      if (combinators[i] == '+') {
        if (previous < 0 || !match_compound(parts[i], strlen(parts[i]), &nodes[previous])) return 0;
        current = previous;
      } else if (previous != -2) {
        return 0;
      }
    } else {
      while (parent >= 0 && !match_compound(parts[i], strlen(parts[i]), &nodes[parent])) {
        parent = nodes[parent].parent;
      }
      if (parent < 0) return 0;
      current = parent;
    }
  }
  return 1;
}

static int rule_matches_node_fast(const CssRule *r, const CssNode *n, int ni) {
  if (r->class_bloom && (n->class_bloom & r->class_bloom) != r->class_bloom) return 0;
  if (r->key_id && strcmp(css_str(n->id), css_str(r->key_id)) != 0) return 0;
  if (r->key_tag && strcmp(css_str(n->tag), css_str(r->key_tag)) != 0) return 0;
  if (r->flags == CSS_RULE_SIMPLE_ID) return 1;
  if (r->flags == CSS_RULE_SIMPLE_TAG) return 1;
  if (r->flags == CSS_RULE_SIMPLE_CLASS) return has_class(css_str(n->classes), css_str(r->key_class));
  if (r->key_class && !has_class(css_str(n->classes), css_str(r->key_class))) return 0;
  return match_selector(css_str(r->selector), ni);
}

static void apply_decl(CssNode *n, const CssDecl *d, int rank, int *ranks, int *orders, int slot, unsigned char origin) {
  const char *dname = css_str(d->name);
  for (int i = 0; i < n->computed_count; i++) {
    if (!strcmp(css_str(n->computed[i].name), dname)) {
      int oldrank = ranks[i];
      int oldorder = orders[i];
      if (rank < oldrank || (rank == oldrank && slot < oldorder)) return;
      n->computed[i] = *d;
      n->style_origin[i] = origin;
      ranks[i] = rank;
      orders[i] = slot;
      return;
    }
  }
  if (n->computed_count >= CSS_MAX_COMPUTED) return;
  int i = n->computed_count++;
  n->computed[i] = *d;
  n->style_origin[i] = origin;
  ranks[i] = rank;
  orders[i] = slot;
}

static int inherited_property(const char *name) {
  static const char *names[] = {
    "color", "font-family", "font-size", "font-style", "font-weight", "line-height",
    "text-align", "text-indent", "text-transform", "letter-spacing", "word-spacing",
    "white-space", "visibility", "cursor", "direction", "list-style", "quotes", "tab-size"
  };
  if (name[0] == '-' && name[1] == '-') return 1;
  for (size_t i = 0; i < sizeof(names) / sizeof(names[0]); i++) {
    if (!strcmp(name, names[i])) return 1;
  }
  return 0;
}

static const char *computed_value(const CssNode *n, const char *name) {
  for (int i = 0; i < n->computed_count; i++) {
    if (n->computed[i].value && !strcmp(css_str(n->computed[i].name), name)) {
      return css_str(n->computed[i].value);
    }
  }
  return NULL;
}

static const char *initial_value(const char *name) {
  if (!strcmp(name, "color")) return "#000000";
  if (!strcmp(name, "font-size")) return "16px";
  if (!strcmp(name, "font-weight")) return "400";
  if (!strcmp(name, "font-style")) return "normal";
  if (!strcmp(name, "line-height")) return "normal";
  if (!strcmp(name, "text-align")) return "start";
  if (!strcmp(name, "visibility")) return "visible";
  if (!strcmp(name, "display")) return "block";
  if (!strcmp(name, "position")) return "static";
  if (!strcmp(name, "box-sizing")) return "border-box";
  if (!strcmp(name, "cursor")) return "auto";
  if (!strcmp(name, "opacity")) return "1";
  if (!strcmp(name, "overflow") || !strcmp(name, "overflow-x") || !strcmp(name, "overflow-y")) return "visible";
  if (!strcmp(name, "flex")) return "0 1 auto";
  if (!strcmp(name, "flex-grow")) return "0";
  if (!strcmp(name, "flex-shrink")) return "1";
  if (!strcmp(name, "flex-basis")) return "auto";
  if (!strcmp(name, "flex-direction")) return "row";
  if (!strcmp(name, "flex-wrap")) return "nowrap";
  if (!strcmp(name, "border-width") || !strcmp(name, "border-radius")) return "0px";
  if (!strcmp(name, "background") || !strcmp(name, "background-color")) return "transparent";
  return NULL;
}

static void resolve_wide_keywords(CssNode *n) {
  for (int i = 0; i < n->computed_count; i++) {
    const char *value = css_str(n->computed[i].value);
    char c0 = (char)tolower((unsigned char)value[0]);
    if (c0 != 'i' && c0 != 'u' && c0 != 'r') continue;
    unsigned char origin = n->style_origin[i];
    char before[CSS_MAX_TEXT];
    int tracked = origin == CSS_ORIGIN_INLINE;
    if (tracked) snprintf(before, sizeof(before), "%s", value);
    const char *pname = css_str(n->computed[i].name);
    int inherit = str_eq_ci(value, "inherit") || (str_eq_ci(value, "unset") && inherited_property(pname));
    int initial = str_eq_ci(value, "initial") || str_eq_ci(value, "revert") || str_eq_ci(value, "revert-layer") || (str_eq_ci(value, "unset") && !inherit);
    if (inherit) {
      const char *parent = n->parent >= 0 ? computed_value(&nodes[n->parent], pname) : NULL;
      const char *replacement = parent ? parent : initial_value(pname);
      n->computed[i].value = replacement ? arena_put(CSS_ARENA_COMPUTE, replacement) : 0;
    } else if (initial) {
      const char *replacement = initial_value(pname);
      n->computed[i].value = replacement ? arena_put(CSS_ARENA_COMPUTE, replacement) : 0;
    }
    if (tracked && strcmp(before, css_str(n->computed[i].value)))
      n->style_origin[i] = CSS_ORIGIN_INLINE_CHANGED;
  }
}

static void resolve_vars(const CssNode *n, const char *input, char *out, size_t cap, int depth) {
  if (!cap) return;
  if (depth > 8) { snprintf(out, cap, "%s", input); return; }
  size_t used = 0;
  const char *p = input;
  while (*p && used < cap - 1) {
    const char *start = strstr(p, "var(");
    if (!start) {
      size_t len = strlen(p);
      if (len > cap - 1 - used) len = cap - 1 - used;
      memcpy(out + used, p, len);
      used += len;
      break;
    }
    size_t prefix = (size_t)(start - p);
    if (prefix > cap - 1 - used) prefix = cap - 1 - used;
    memcpy(out + used, p, prefix);
    used += prefix;
    const char *q = start + 4;
    int nesting = 1;
    const char *end = q;
    const char *comma = NULL;
    while (*end && nesting) {
      if (end[0] == '(') nesting++;
      else if (end[0] == ')') nesting--;
      else if (end[0] == ',' && nesting == 1 && !comma) comma = end;
      if (nesting) end++;
    }
    if (nesting) {
      size_t len = strlen(start);
      if (len > cap - 1 - used) len = cap - 1 - used;
      memcpy(out + used, start, len);
      used += len;
      break;
    }
    const char *name_end = comma ? comma : end;
    char name[96];
    size_t nl = (size_t)(name_end - q);
    if (nl >= sizeof(name)) nl = sizeof(name) - 1;
    memcpy(name, q, nl);
    name[nl] = 0;
    trim(name);
    const char *replacement = name[0] ? computed_value(n, name) : NULL;
    char fallback[CSS_MAX_TEXT] = "";
    if (!replacement && comma) {
      size_t fl = (size_t)(end - comma - 1);
      if (fl >= sizeof(fallback)) fl = sizeof(fallback) - 1;
      memcpy(fallback, comma + 1, fl);
      fallback[fl] = 0;
      trim(fallback);
      replacement = fallback;
    }
    if (replacement) {
      char expanded[CSS_MAX_TEXT];
      resolve_vars(n, replacement, expanded, sizeof(expanded), depth + 1);
      size_t len = strlen(expanded);
      if (len > cap - 1 - used) len = cap - 1 - used;
      memcpy(out + used, expanded, len);
      used += len;
    }
    p = end + 1;
  }
  out[used] = 0;
}

static float read_font_size(const CssNode *n) {
  const char *v = computed_value(n, "font-size");
  if (!v || !*v) return 16.0f;
  char *end = NULL;
  float x = strtof(v, &end);
  return end != v && x > 0 ? x : 16.0f;
}

static int is_length_property(const char *name) {
  static const char *names[] = {
    "width", "height", "min-width", "min-height", "max-width", "max-height",
    "font-size", "letter-spacing", "word-spacing", "text-indent",
    "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
    "padding-inline-start", "padding-inline-end", "padding-block-start", "padding-block-end",
    "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
    "margin-inline-start", "margin-inline-end", "margin-block-start", "margin-block-end",
    "inset", "inset-inline-start", "inset-inline-end", "inset-block-start", "inset-block-end",
    "gap", "row-gap", "column-gap",
    "border-width", "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
    "outline-width", "border-radius", "flex-basis",
    "top", "right", "bottom", "left"
  };
  for (size_t i = 0; i < sizeof(names) / sizeof(names[0]); i++) {
    if (!strcmp(name, names[i])) return 1;
  }
  return 0;
}

static int is_color_property(const char *name) {
  return !strcmp(name, "color") || !strcmp(name, "background") || !strcmp(name, "background-color") ||
         !strcmp(name, "border-color") || !strcmp(name, "border-top-color") ||
         !strcmp(name, "border-right-color") || !strcmp(name, "border-bottom-color") ||
         !strcmp(name, "border-left-color") || !strcmp(name, "outline-color") ||
         !strcmp(name, "text-decoration-color") || !strcmp(name, "accent-color");
}

typedef struct CssMathValue { float value; int length; } CssMathValue;
typedef struct CssMathParser { const char *p; CssNode *node; int index; const char *property; int valid; } CssMathParser;

static void math_space(CssMathParser *m) { while (isspace((unsigned char)*m->p)) m->p++; }

static float math_unit_factor(CssMathParser *m, const char *unit) {
  CssNode *n = m->node;
  const char *property = m->property;
  if (!*unit || !strcmp(unit, "px")) return 1.0f;
  if (!strcmp(unit, "em")) {
    return !strcmp(property, "font-size") ? (n->parent >= 0 ? read_font_size(&nodes[n->parent]) : 16.0f) : read_font_size(n);
  }
  if (!strcmp(unit, "rem")) {
    int root = m->index;
    while (nodes[root].parent >= 0) root = nodes[root].parent;
    return root == m->index && !strcmp(property, "font-size") ? 16.0f : read_font_size(&nodes[root]);
  }
  if (!strcmp(unit, "vw")) return viewport_width / 100.0f;
  if (!strcmp(unit, "vh")) return viewport_height / 100.0f;
  if (!strcmp(unit, "vmin")) return (viewport_width < viewport_height ? viewport_width : viewport_height) / 100.0f;
  if (!strcmp(unit, "vmax")) return (viewport_width > viewport_height ? viewport_width : viewport_height) / 100.0f;
  if (!strcmp(unit, "in")) return 96.0f;
  if (!strcmp(unit, "cm")) return 96.0f / 2.54f;
  if (!strcmp(unit, "mm")) return 96.0f / 25.4f;
  if (!strcmp(unit, "q")) return 96.0f / 101.6f;
  if (!strcmp(unit, "pt")) return 96.0f / 72.0f;
  if (!strcmp(unit, "pc")) return 16.0f;
  if (!strcmp(unit, "%")) {
    float reference = viewport_width;
    const char *parent_dir = n->parent >= 0 ? computed_value(&nodes[n->parent], "flex-direction") : NULL;
    int is_col_basis = !strcmp(property, "flex-basis") && parent_dir && !strcmp(parent_dir, "column");
    if (!strcmp(property, "font-size")) {
      reference = n->parent >= 0 ? read_font_size(&nodes[n->parent]) : 16.0f;
    } else if (!strcmp(property, "height") || !strcmp(property, "min-height") || !strcmp(property, "max-height") ||
               !strcmp(property, "row-gap") || !strcmp(property, "top") || !strcmp(property, "bottom") || is_col_basis) {
      reference = viewport_height;
      if (n->parent >= 0) {
        const char *pv = computed_value(&nodes[n->parent], "height");
        if (pv && *pv) {
          char *pe = NULL;
          float ph = strtof(pv, &pe);
          if (pe != pv && (!*pe || !strcmp(pe, "px"))) reference = ph;
        }
      }
    } else if (n->parent >= 0) {
      const char *pv = computed_value(&nodes[n->parent], "width");
      if (pv && *pv) {
        char *pe = NULL;
        float pw = strtof(pv, &pe);
        if (pe != pv && (!*pe || !strcmp(pe, "px"))) reference = pw;
      }
    }
    return reference / 100.0f;
  }
  m->valid = 0;
  return 0.0f;
}

static CssMathValue math_expression(CssMathParser *m);

static CssMathValue math_primary(CssMathParser *m) {
  math_space(m);
  CssMathValue bad = { 0.0f, 0 };
  if (!*m->p) { m->valid = 0; return bad; }
  if (*m->p == '+' || *m->p == '-') {
    char sign = *m->p++;
    CssMathValue v = math_primary(m);
    if (sign == '-') v.value = -v.value;
    return v;
  }
  if (*m->p == '(') {
    m->p++;
    CssMathValue v = math_expression(m);
    math_space(m);
    if (*m->p != ')') m->valid = 0;
    else m->p++;
    return v;
  }
  if (isalpha((unsigned char)*m->p)) {
    char fn[16];
    int n = 0;
    while (isalpha((unsigned char)*m->p)) {
      if (n < 15) fn[n++] = (char)tolower((unsigned char)*m->p);
      m->p++;
    }
    fn[n] = 0;
    math_space(m);
    if (*m->p != '(') { m->valid = 0; return bad; }
    m->p++;
    if (!strcmp(fn, "calc")) {
      CssMathValue v = math_expression(m);
      math_space(m);
      if (*m->p == ')') m->p++;
      else m->valid = 0;
      return v;
    }
    if (strcmp(fn, "min") && strcmp(fn, "max") && strcmp(fn, "clamp")) { m->valid = 0; return bad; }
    CssMathValue args[8];
    int count = 0;
    while (m->valid && count < 8) {
      args[count++] = math_expression(m);
      math_space(m);
      if (*m->p == ',') { m->p++; continue; }
      break;
    }
    if (*m->p == ')') m->p++;
    else m->valid = 0;
    if (!m->valid || !count || (!strcmp(fn, "clamp") && count != 3)) return bad;
    for (int i = 1; i < count; i++) if (args[i].length != args[0].length) m->valid = 0;
    if (!m->valid) return bad;
    CssMathValue result = args[0];
    if (!strcmp(fn, "min")) {
      for (int i = 1; i < count; i++) if (args[i].value < result.value) result = args[i];
    } else if (!strcmp(fn, "max")) {
      for (int i = 1; i < count; i++) if (args[i].value > result.value) result = args[i];
    } else {
      result.value = fmaxf(args[0].value, fminf(args[1].value, args[2].value));
    }
    return result;
  }
  char *end = NULL;
  float number = strtof(m->p, &end);
  if (end == m->p) { m->valid = 0; return bad; }
  m->p = end;
  char unit[16];
  int i = 0;
  while ((isalpha((unsigned char)*m->p) || *m->p == '%') && i < 15) {
    unit[i++] = (char)tolower((unsigned char)*m->p++);
  }
  unit[i] = 0;
  CssMathValue result = { number, 0 };
  if (unit[0]) { result.value *= math_unit_factor(m, unit); result.length = 1; }
  else if (number != 0.0f) result.length = 0;
  return result;
}

static CssMathValue math_term(CssMathParser *m) {
  CssMathValue a = math_primary(m);
  while (m->valid) {
    math_space(m);
    char op = *m->p;
    if (op != '*' && op != '/') break;
    m->p++;
    CssMathValue b = math_primary(m);
    if (op == '*') {
      if (a.length && b.length) { m->valid = 0; break; }
      a.value *= b.value;
      a.length = a.length || b.length;
    } else {
      if (b.length || b.value == 0.0f) { m->valid = 0; break; }
      a.value /= b.value;
    }
  }
  return a;
}

static CssMathValue math_expression(CssMathParser *m) {
  CssMathValue a = math_term(m);
  while (m->valid) {
    math_space(m);
    char op = *m->p;
    if (op != '+' && op != '-') break;
    m->p++;
    CssMathValue b = math_term(m);
    if (a.length != b.length) { m->valid = 0; break; }
    a.value = op == '+' ? a.value + b.value : a.value - b.value;
  }
  return a;
}

static int evaluate_math(CssNode *n, int node_index, const char *property, const char *value, float *result) {
  CssMathParser m = { value, n, node_index, property, 1 };
  CssMathValue v = math_expression(&m);
  math_space(&m);
  if (!m.valid || *m.p || (!v.length && v.value != 0.0f)) return 0;
  *result = v.value;
  return 1;
}

static void resolve_length_slot(CssNode *n, int node_index, int slot) {
  const char *property = css_str(n->computed[slot].name);
  if (!is_length_property(property)) return;
  const char *v = css_str(n->computed[slot].value);
  if (!*v) return;
  char *end = NULL;
  float number = strtof(v, &end);
  if (end == v) {
    float calculated = 0.0f;
    if (evaluate_math(n, node_index, property, v, &calculated)) {
      char resolved[64];
      snprintf(resolved, sizeof(resolved), "%.4fpx", calculated);
      n->computed[slot].value = arena_put(CSS_ARENA_COMPUTE, resolved);
    }
    return;
  }
  while (isspace((unsigned char)*end)) end++;
  if (!strcmp(end, "px")) return;
  char unit[16];
  snprintf(unit, sizeof(unit), "%s", end);
  to_lower_str(unit);
  CssMathParser m = { v, n, node_index, property, 1 };
  if (!*unit && number != 0.0f) return;
  float factor = math_unit_factor(&m, unit);
  if (!m.valid) return;
  char resolved[64];
  snprintf(resolved, sizeof(resolved), "%.4fpx", number * factor);
  n->computed[slot].value = arena_put(CSS_ARENA_COMPUTE, resolved);
}

static void resolve_aspect_ratio_slot(CssNode *n, int slot) {
  const char *value = css_str(n->computed[slot].value);
  if (!*value) return;
  char *end = NULL;
  float numerator = strtof(value, &end);
  if (end == value || numerator <= 0) return;
  while (isspace((unsigned char)*end)) end++;
  float ratio = numerator;
  if (*end == '/') {
    char *den_end = NULL;
    float denominator = strtof(end + 1, &den_end);
    if (den_end == end + 1 || denominator <= 0) return;
    ratio = numerator / denominator;
  }
  char normalized[64];
  snprintf(normalized, sizeof(normalized), "%.6f", ratio);
  n->computed[slot].value = arena_put(CSS_ARENA_COMPUTE, normalized);
}

static float clamp_color(float v) { return v < 0 ? 0 : (v > 255 ? 255 : v); }

static void color_hex(char *out, size_t cap, float r, float g, float b, float a, int has_alpha) {
  int ri = (int)(clamp_color(r) + 0.5f);
  int gi = (int)(clamp_color(g) + 0.5f);
  int bi = (int)(clamp_color(b) + 0.5f);
  if (has_alpha) {
    float ca = a < 0.0f ? 0.0f : (a > 1.0f ? 1.0f : a);
    int ai = (int)(ca * 255.0f + 0.5f);
    snprintf(out, cap, "#%02x%02x%02x%02x", ri, gi, bi, ai);
  } else {
    snprintf(out, cap, "#%02x%02x%02x", ri, gi, bi);
  }
}

static float parse_hue_degrees(const char *s, int *ok) {
  char *end = NULL;
  float h = strtof(s, &end);
  if (end == s) { *ok = 0; return 0.0f; }
  while (isspace((unsigned char)*end)) end++;
  if (!*end || str_eq_ci(end, "deg")) { /* degrees */ }
  else if (str_eq_ci(end, "rad")) h = h * (180.0f / 3.14159265358979f);
  else if (str_eq_ci(end, "grad")) h = h * 0.9f;
  else if (str_eq_ci(end, "turn")) h = h * 360.0f;
  else { *ok = 0; return 0.0f; }
  h = fmodf(h, 360.0f);
  if (h < 0.0f) h += 360.0f;
  return h;
}

static int parse_color_components(const char *value, char tokens[4][64], int *count, int *has_alpha) {
  const char *open = strchr(value, '(');
  const char *close = strrchr(value, ')');
  if (!open || !close || close <= open) return 0;
  char body[160];
  size_t len = (size_t)(close - open - 1);
  if (len >= sizeof(body)) return 0;
  memcpy(body, open + 1, len);
  body[len] = 0;
  trim(body);
  *count = 0;
  *has_alpha = 0;
  if (strchr(body, ',')) {
    char *p = body;
    while (*p && *count < 4) {
      while (isspace((unsigned char)*p)) p++;
      char *start = p;
      while (*p && *p != ',') p++;
      char saved = *p;
      *p = 0;
      trim(start);
      snprintf(tokens[*count], 64, "%.63s", start);
      (*count)++;
      if (!saved) break;
      p++;
    }
    *has_alpha = (*count == 4);
    return *count >= 3;
  }
  char *slash = strchr(body, '/');
  char alpha_tok[64] = "";
  if (slash) {
    *slash = 0;
    snprintf(alpha_tok, sizeof(alpha_tok), "%.63s", slash + 1);
    trim(alpha_tok);
    *has_alpha = 1;
  }
  char *p = body;
  while (*p && *count < 3) {
    while (isspace((unsigned char)*p)) p++;
    if (!*p) break;
    char *start = p;
    while (*p && !isspace((unsigned char)*p)) p++;
    char saved = *p;
    *p = 0;
    snprintf(tokens[*count], 64, "%.63s", start);
    (*count)++;
    if (!saved) break;
    p++;
  }
  if (*has_alpha && alpha_tok[0]) {
    snprintf(tokens[3], 64, "%.63s", alpha_tok);
    if (*count == 3) *count = 4;
  }
  return *count >= 3;
}

static int parse_number_or_percent(const char *s, float *out, int *is_pct) {
  char buf[64];
  snprintf(buf, sizeof(buf), "%s", s);
  trim(buf);
  size_t n = strlen(buf);
  *is_pct = (n > 0 && buf[n - 1] == '%');
  if (*is_pct) buf[n - 1] = 0;
  char *end = NULL;
  *out = strtof(buf, &end);
  return end != buf && *skip_space(end) == 0;
}

static void normalize_color_slot(CssNode *n, int slot) {
  const char *property = css_str(n->computed[slot].name);
  const char *raw = css_str(n->computed[slot].value);
  if (!*raw) return;
  if (str_eq_ci(raw, "currentColor")) {
    if (strcmp(property, "color")) {
      const char *current = computed_value(n, "color");
      if (current) n->computed[slot].value = arena_put(CSS_ARENA_COMPUTE, current);
    }
    return;
  }
  /* Fast path: already normalized lowercase #rrggbb or #rrggbbaa */
  if (raw[0] == '#') {
    size_t len = strlen(raw);
    if (len == 7 || len == 9) {
      int has_upper = 0;
      for (size_t i = 1; i < len; i++) {
        if (raw[i] >= 'A' && raw[i] <= 'F') { has_upper = 1; break; }
      }
      if (!has_upper) return;
      char low[16];
      memcpy(low, raw, len + 1);
      to_lower_str(low);
      n->computed[slot].value = arena_put(CSS_ARENA_COMPUTE, low);
      return;
    }
    if (len == 4 || len == 5) {
      int r = 0, g = 0, b = 0, a = 15;
      if (sscanf(raw + 1, "%1x%1x%1x", &r, &g, &b) != 3) return;
      if (len == 5 && sscanf(raw + 4, "%1x", &a) != 1) return;
      char expanded[16];
      if (len == 5) snprintf(expanded, sizeof(expanded), "#%02x%02x%02x%02x", r * 17, g * 17, b * 17, a * 17);
      else snprintf(expanded, sizeof(expanded), "#%02x%02x%02x", r * 17, g * 17, b * 17);
      n->computed[slot].value = arena_put(CSS_ARENA_COMPUTE, expanded);
      return;
    }
    return;
  }
  char value[CSS_MAX_TEXT];
  snprintf(value, sizeof(value), "%s", raw);
  to_lower_str(value);
  trim(value);

  static const struct { const char *name, *hex; } named[] = {
    {"black", "#000000"}, {"white", "#ffffff"}, {"red", "#ff0000"}, {"green", "#008000"},
    {"blue", "#0000ff"}, {"yellow", "#ffff00"}, {"gray", "#808080"}, {"grey", "#808080"},
    {"silver", "#c0c0c0"}, {"maroon", "#800000"}, {"olive", "#808000"}, {"lime", "#00ff00"},
    {"aqua", "#00ffff"}, {"cyan", "#00ffff"}, {"teal", "#008080"}, {"navy", "#000080"},
    {"fuchsia", "#ff00ff"}, {"magenta", "#ff00ff"}, {"purple", "#800080"}, {"orange", "#ffa500"},
    {"pink", "#ffc0cb"}, {"rebeccapurple", "#663399"}, {"transparent", "#00000000"},
    {"lightgray", "#d3d3d3"}, {"lightgrey", "#d3d3d3"}, {"darkgray", "#a9a9a9"}, {"darkgrey", "#a9a9a9"},
    {"dimgray", "#696969"}, {"dimgrey", "#696969"}, {"slategray", "#708090"}, {"slategrey", "#708090"},
    {"lightslategray", "#778899"}, {"lightslategrey", "#778899"}, {"darkslategray", "#2f4f4f"},
    {"darkslategrey", "#2f4f4f"}, {"whitesmoke", "#f5f5f5"}, {"gainsboro", "#dcdcdc"},
    {"aliceblue", "#f0f8ff"}, {"ivory", "#fffff0"}, {"beige", "#f5f5dc"}, {"lavender", "#e6e6fa"},
    {"crimson", "#dc143c"}, {"tomato", "#ff6347"}, {"coral", "#ff7f50"}, {"salmon", "#fa8072"},
    {"orangered", "#ff4500"}, {"gold", "#ffd700"}, {"khaki", "#f0e68c"}, {"brown", "#a52a2a"},
    {"chocolate", "#d2691e"}, {"sienna", "#a0522d"}, {"tan", "#d2b48c"}, {"wheat", "#f5deb3"},
    {"indigo", "#4b0082"}, {"violet", "#ee82ee"}, {"plum", "#dda0dd"}, {"hotpink", "#ff69b4"},
    {"deeppink", "#ff1493"}, {"royalblue", "#4169e1"}, {"steelblue", "#4682b4"},
    {"cornflowerblue", "#6495ed"}, {"skyblue", "#87ceeb"}, {"lightblue", "#add8e6"},
    {"darkblue", "#00008b"}, {"midnightblue", "#191970"}, {"turquoise", "#40e0d0"},
    {"seagreen", "#2e8b57"}, {"forestgreen", "#228b22"}, {"darkgreen", "#006400"},
    {"darkred", "#8b0000"}, {"springgreen", "#00ff7f"}, {"yellowgreen", "#9acd32"},
    {"chartreuse", "#7fff00"}, {"firebrick", "#b22222"}, {"indianred", "#cd5c5c"}
  };
  for (size_t i = 0; i < sizeof(named) / sizeof(named[0]); i++) {
    if (!strcmp(value, named[i].name)) {
      n->computed[slot].value = arena_put(CSS_ARENA_COMPUTE, named[i].hex);
      return;
    }
  }

  char tokens[4][64];
  int count = 0, has_alpha = 0;
  if (!strncmp(value, "rgb(", 4) || !strncmp(value, "rgba(", 5)) {
    if (!parse_color_components(value, tokens, &count, &has_alpha) || count < 3) return;
    float c[3];
    for (int i = 0; i < 3; i++) {
      int pct = 0;
      if (!parse_number_or_percent(tokens[i], &c[i], &pct)) return;
      if (pct) c[i] *= 2.55f;
    }
    float alpha = 1.0f;
    if (has_alpha) {
      int apct = 0;
      if (!parse_number_or_percent(tokens[3], &alpha, &apct)) return;
      if (apct) alpha /= 100.0f;
    }
    char hex[32];
    color_hex(hex, sizeof(hex), c[0], c[1], c[2], alpha, has_alpha);
    n->computed[slot].value = arena_put(CSS_ARENA_COMPUTE, hex);
  } else if (!strncmp(value, "hsl(", 4) || !strncmp(value, "hsla(", 5)) {
    if (!parse_color_components(value, tokens, &count, &has_alpha) || count < 3) return;
    int ok = 1;
    float h = parse_hue_degrees(tokens[0], &ok);
    float s = 0, l = 0;
    int sp = 0, lp = 0;
    if (!ok || !parse_number_or_percent(tokens[1], &s, &sp) || !sp || !parse_number_or_percent(tokens[2], &l, &lp) || !lp) return;
    float sat = s < 0 ? 0 : (s > 100 ? 1 : s / 100.0f);
    float light = l < 0 ? 0 : (l > 100 ? 1 : l / 100.0f);
    float chroma = (1.0f - fabsf(2.0f * light - 1.0f)) * sat;
    float x = chroma * (1.0f - fabsf(fmodf(h / 60.0f, 2.0f) - 1.0f));
    float m = light - chroma / 2.0f;
    float r = 0, g = 0, b = 0;
    if (h < 60) { r = chroma; g = x; }
    else if (h < 120) { r = x; g = chroma; }
    else if (h < 180) { g = chroma; b = x; }
    else if (h < 240) { g = x; b = chroma; }
    else if (h < 300) { r = x; b = chroma; }
    else { r = chroma; b = x; }
    float alpha = 1.0f;
    if (has_alpha) {
      int apct = 0;
      if (!parse_number_or_percent(tokens[3], &alpha, &apct)) return;
      if (apct) alpha /= 100.0f;
    }
    char hex[32];
    color_hex(hex, sizeof(hex), (r + m) * 255.0f, (g + m) * 255.0f, (b + m) * 255.0f, alpha, has_alpha);
    n->computed[slot].value = arena_put(CSS_ARENA_COMPUTE, hex);
  } else if (!strncmp(value, "hwb(", 4)) {
    if (!parse_color_components(value, tokens, &count, &has_alpha) || count < 3) return;
    int ok = 1;
    float h = parse_hue_degrees(tokens[0], &ok);
    float w = 0, bk = 0;
    int wp = 0, bp = 0;
    if (!ok || !parse_number_or_percent(tokens[1], &w, &wp) || !wp || !parse_number_or_percent(tokens[2], &bk, &bp) || !bp) return;
    w /= 100.0f; bk /= 100.0f;
    if (w < 0) w = 0;
    if (bk < 0) bk = 0;
    float sum = w + bk;
    if (sum > 1.0f) { w /= sum; bk /= sum; }
    float x = 1.0f - fabsf(fmodf(h / 60.0f, 2.0f) - 1.0f);
    float r = 0, g = 0, b = 0;
    if (h < 60) { r = 1; g = x; }
    else if (h < 120) { r = x; g = 1; }
    else if (h < 180) { g = 1; b = x; }
    else if (h < 240) { g = x; b = 1; }
    else if (h < 300) { r = x; b = 1; }
    else { r = 1; b = x; }
    r = r * (1.0f - w - bk) + w;
    g = g * (1.0f - w - bk) + w;
    b = b * (1.0f - w - bk) + w;
    float alpha = 1.0f;
    if (has_alpha) {
      int apct = 0;
      if (!parse_number_or_percent(tokens[3], &alpha, &apct)) return;
      if (apct) alpha /= 100.0f;
    }
    char hex[32];
    color_hex(hex, sizeof(hex), r * 255.0f, g * 255.0f, b * 255.0f, alpha, has_alpha);
    n->computed[slot].value = arena_put(CSS_ARENA_COMPUTE, hex);
  }
}

HOLLOW_EXPORT int hollow_css_compute(void) {
  arena_reset(CSS_ARENA_COMPUTE);
  for (int ni = 0; ni < node_count; ni++) {
    CssNode *n = &nodes[ni];
    n->computed_count = 0;
    int ranks[CSS_MAX_COMPUTED] = { 0 };
    int orders[CSS_MAX_COMPUTED] = { 0 };
    if (n->parent >= 0) {
      CssNode *parent = &nodes[n->parent];
      for (int pi = 0; pi < parent->computed_count && n->computed_count < CSS_MAX_COMPUTED; pi++) {
        if (!inherited_property(css_str(parent->computed[pi].name))) continue;
        int ci = n->computed_count++;
        n->computed[ci] = parent->computed[pi];
        n->style_origin[ci] = parent->style_origin[pi];
        ranks[ci] = 0;
        orders[ci] = 0;
      }
    }
    for (int ri = 0; ri < rule_count; ri++) {
      const CssRule *r = &rules[ri];
      if (!rule_matches_node_fast(r, n, ni)) continue;
      int base_rank = r->specificity + 1;
      for (int d = 0; d < r->decl_count; d++) {
        const CssDecl *decl = &rule_decls[r->decl_start + (uint32_t)d];
        apply_decl(n, decl, base_rank + (decl->important ? 10000000 : 0), ranks, orders, (int)r->order, CSS_ORIGIN_RULE);
      }
    }
    if (n->inline_style) {
      const char *istyle = css_str(n->inline_style);
      if (*istyle) {
        CssDecl inline_decls[CSS_MAX_DECLS];
        int ic = parse_decls(CSS_ARENA_COMPUTE, istyle, istyle + strlen(istyle), inline_decls, CSS_MAX_DECLS);
        for (int d = 0; d < ic; d++) {
          apply_decl(n, &inline_decls[d], 1000000 + (inline_decls[d].important ? 10000000 : 0), ranks, orders, INT_MAX, CSS_ORIGIN_INLINE);
        }
      }
    }
    resolve_wide_keywords(n);
    int font_slot = -1;
    for (int d = 0; d < n->computed_count; d++) {
      const char *val = css_str(n->computed[d].value);
      int tracked = n->style_origin[d] == CSS_ORIGIN_INLINE;
      char before[CSS_MAX_TEXT];
      if (tracked) snprintf(before, sizeof(before), "%s", val);
      if (strstr(val, "var(")) {
        char expanded[CSS_MAX_TEXT];
        resolve_vars(n, val, expanded, sizeof(expanded), 0);
        n->computed[d].value = arena_put(CSS_ARENA_COMPUTE, expanded);
      }
      const char *pname = css_str(n->computed[d].name);
      if (!strcmp(pname, "font-size")) font_slot = d;
      else if (!strcmp(pname, "aspect-ratio")) resolve_aspect_ratio_slot(n, d);
      else if (is_color_property(pname)) normalize_color_slot(n, d);
      if (tracked && strcmp(before, css_str(n->computed[d].value)))
        n->style_origin[d] = CSS_ORIGIN_INLINE_CHANGED;
    }
    if (font_slot >= 0) {
      int tracked = n->style_origin[font_slot] == CSS_ORIGIN_INLINE;
      char before[CSS_MAX_TEXT];
      if (tracked) snprintf(before, sizeof(before), "%s", css_str(n->computed[font_slot].value));
      resolve_length_slot(n, ni, font_slot);
      if (tracked && strcmp(before, css_str(n->computed[font_slot].value)))
        n->style_origin[font_slot] = CSS_ORIGIN_INLINE_CHANGED;
    }
    for (int d = 0; d < n->computed_count; d++) {
      if (d == font_slot) continue;
      int tracked = n->style_origin[d] == CSS_ORIGIN_INLINE;
      char before[CSS_MAX_TEXT];
      if (tracked) snprintf(before, sizeof(before), "%s", css_str(n->computed[d].value));
      resolve_length_slot(n, ni, d);
      if (tracked && strcmp(before, css_str(n->computed[d].value)))
        n->style_origin[d] = CSS_ORIGIN_INLINE_CHANGED;
    }
  }
  return 1;
}

HOLLOW_EXPORT int hollow_css_get_node_count(void) { return node_count; }

HOLLOW_EXPORT int hollow_css_get_property(int node, const char *property, char *out, int capacity) {
  if (node < 0 || node >= node_count || !property || !out || capacity <= 0) return 0;
  CssNode *n = &nodes[node];
  for (int i = 0; i < n->computed_count; i++) {
    if (n->computed[i].value && !strcmp(css_str(n->computed[i].name), property)) {
      snprintf(out, (size_t)capacity, "%s", css_str(n->computed[i].value));
      return 1;
    }
  }
  out[0] = 0;
  return 0;
}

HOLLOW_EXPORT int hollow_css_get_diagnostic(char *out, int capacity) {
  if (!out || capacity <= 0) return 0;
  snprintf(out, (size_t)capacity, "%s", diagnostics);
  return (int)strlen(diagnostics);
}

HOLLOW_EXPORT int hollow_css_get_computed_style(int node, char *out, int capacity) {
  if (node < 0 || node >= node_count || !out || capacity <= 0) return 0;
  size_t used = 0;
  out[0] = 0;
  CssNode *n = &nodes[node];
  for (int i = 0; i < n->computed_count; i++) {
    const char *name = css_str(n->computed[i].name);
    const char *val = css_str(n->computed[i].value);
    if (!*name || !*val) continue;
    int written = snprintf(out + used, (size_t)capacity - used, "%s=%s\n", name, val);
    if (written < 0) break;
    if ((size_t)written >= ((size_t)capacity - used)) { used = (size_t)capacity - 1; break; }
    used += (size_t)written;
  }
  return (int)used;
}

/* Like hollow_css_get_computed_style, but omits declarations the JS runtime
   already has (untouched inline style) and inherited declarations that layout
   inherits on its own. That keeps per-frame bridging small on large trees. */
HOLLOW_EXPORT int hollow_css_get_applied_style(int node, char *out, int capacity) {
  if (node < 0 || node >= node_count || !out || capacity <= 0) return 0;
  size_t used = 0;
  out[0] = 0;
  CssNode *n = &nodes[node];
  for (int i = 0; i < n->computed_count; i++) {
    unsigned char origin = n->style_origin[i];
    if (origin == CSS_ORIGIN_INHERITED || origin == CSS_ORIGIN_INLINE) continue;
    const char *name = css_str(n->computed[i].name);
    const char *val = css_str(n->computed[i].value);
    if (!*name || !*val) continue;
    if (origin == CSS_ORIGIN_RULE && name[0] == '-' && name[1] == '-') continue;
    if (origin == CSS_ORIGIN_INLINE_CHANGED && name[0] == '-' && name[1] == '-') continue;
    int written = snprintf(out + used, (size_t)capacity - used, "%s=%s\n", name, val);
    if (written < 0) break;
    if ((size_t)written >= ((size_t)capacity - used)) { used = (size_t)capacity - 1; break; }
    used += (size_t)written;
  }
  return (int)used;
}
