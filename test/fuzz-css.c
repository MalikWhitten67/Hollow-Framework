/* Seeded robustness fuzzing for the native CSS parser and cascade engine.
 *
 * Build: gcc -std=c11 -Wall -Wextra -ICore test/fuzz-css.c -lm -o fuzz-css
 * Run:   ./fuzz-css [iterations] [seed]
 * Env:   FUZZ_CSS_ITERS, FUZZ_CSS_SEED
 *
 * Each iteration builds random stylesheets (structured rules and at-rules,
 * token soup, raw bytes, or mutations of the previous corpus), attaches a
 * random render tree and validates the public API contract: outputs are
 * NUL-terminated and bounded by the capacity, return values stay in range,
 * invalid arguments are rejected, and computing the same input twice (after
 * a reset and without one) yields identical results. A failure prints the
 * seed and iteration so it can be replayed with "./fuzz-css N SEED".
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>

#include "../Core/common/hollow_css.c"

#define MAX_NODES 20
#define MAX_SHEETS 3
#define SHEET_CAP 4096
#define STYLE_CAP 320
#define BUF_CAP 8192
#define CORPUS_SIZE 8

static uint64_t fuzz_seed = 0x5eedULL;
static long fuzz_iteration = 0;
static long fuzz_checks = 0;

static void fail(const char *message) {
  fprintf(stderr, "FAIL seed=%llu iteration=%ld: %s\n",
          (unsigned long long)fuzz_seed, fuzz_iteration, message);
  exit(1);
}

#define CHECK(cond, msg) do { fuzz_checks++; if (!(cond)) fail(msg); } while (0)

/* ---- deterministic PRNG (xorshift64*) ---- */
static uint64_t rng_state = 0x9e3779b97f4a7c15ULL;

static void rng_seed(uint64_t seed) {
  rng_state = seed ? seed : 0x9e3779b97f4a7c15ULL;
}

static uint64_t rng_u64(void) {
  uint64_t x = rng_state;
  x ^= x >> 12;
  x ^= x << 25;
  x ^= x >> 27;
  rng_state = x;
  return x * 2685821657736338717ULL;
}

static uint32_t rng_below(uint32_t n) {
  return n ? (uint32_t)(rng_u64() % n) : 0;
}

static int rng_range(int lo, int hi) {
  if (hi <= lo) return lo;
  return lo + (int)rng_below((uint32_t)(hi - lo + 1));
}

static int rng_chance(int percent) {
  return (int)rng_below(100) < percent;
}

/* ---- growable string buffer ---- */
typedef struct {
  char *data;
  size_t len;
  size_t cap;
} Buf;

static void buf_init(Buf *b) {
  b->cap = 512;
  b->len = 0;
  b->data = (char *)malloc(b->cap);
  if (!b->data) {
    fprintf(stderr, "out of memory\n");
    exit(1);
  }
  b->data[0] = 0;
}

static void buf_free(Buf *b) {
  free(b->data);
  b->data = NULL;
  b->len = 0;
  b->cap = 0;
}

static void buf_clear(Buf *b) {
  b->len = 0;
  if (b->data) b->data[0] = 0;
}

static void buf_add_n(Buf *b, const char *s, size_t n) {
  if (b->len >= BUF_CAP) return;
  if (n > (size_t)BUF_CAP - b->len) n = (size_t)BUF_CAP - b->len;
  if (b->len + n + 1 > b->cap) {
    while (b->cap < b->len + n + 1) b->cap *= 2;
    b->data = (char *)realloc(b->data, b->cap);
    if (!b->data) {
      fprintf(stderr, "out of memory\n");
      exit(1);
    }
  }
  memcpy(b->data + b->len, s, n);
  b->len += n;
  b->data[b->len] = 0;
}

static void buf_add(Buf *b, const char *s) {
  buf_add_n(b, s, strlen(s));
}

static void buf_addc(Buf *b, char c) {
  buf_add_n(b, &c, 1);
}

static void buf_insert(Buf *b, size_t pos, const char *s) {
  size_t n = strlen(s);
  if (pos > b->len) pos = b->len;
  if (b->len + n > BUF_CAP) n = (size_t)BUF_CAP - b->len;
  if (n == 0) return;
  if (b->len + n + 1 > b->cap) {
    while (b->cap < b->len + n + 1) b->cap *= 2;
    b->data = (char *)realloc(b->data, b->cap);
    if (!b->data) {
      fprintf(stderr, "out of memory\n");
      exit(1);
    }
  }
  memmove(b->data + pos + n, b->data + pos, b->len - pos + 1);
  memcpy(b->data + pos, s, n);
  b->len += n;
  b->data[b->len] = 0;
}

static void copy_str(char *dst, size_t cap, const char *src) {
  if (!cap) return;
  size_t n = src ? strlen(src) : 0;
  if (n >= cap) n = cap - 1;
  if (n) memcpy(dst, src, n);
  dst[n] = 0;
}

/* ---- CSS fragment pools ---- */
static const char *const SELECTORS[] = {
  "#app", ".card", ".card.active", "box", "row", "div", "span", "*", "box > span",
  "div + p", "h1 ~ p", "[data-x]", "[data-x=\"1\"]", "[data-x~='a b']", ":hover",
  ":focus-visible", ":disabled", ":nth-child(2n+1)", ":nth-child(odd)", ":not(.a)",
  ":is(.a, #b)", ":where(div)", "box:first-child", "box::before", "box::after",
  "a, b", ".a .b", ".a>.b", ".a + .b", "#id.class[data-x]", ":root", "box:empty",
  "box:has(> .b)", "div:nth-of-type(2)", ".card[data-state=\"on\"]", "box:active",
  "row:last-child", "#app box", ".x, .y .z, #w"
};

static const char *const DECLS[] = {
  "color: red", "background: #fff", "background: linear-gradient(90deg, #fff, #000)",
  "background: rgb(10 20 30 / 50%)", "background-color: rgba(0, 0, 0, .5)",
  "width: 100px", "width: 50%", "width: calc(100% - 2 * 8px)", "height: 10em",
  "min-width: 0", "max-width: min(100%, 400px)", "padding: 4px 8px 4px 8px",
  "margin: auto", "display: none", "display: flex", "display: contents",
  "flex: 1 1 auto", "flex-direction: row", "gap: 1rem", "position: absolute",
  "inset: 0 auto 0 0", "top: 50%", "left: calc(50% - 4px)", "z-index: 10",
  "font-family: 'Inter', system-ui, sans-serif", "font-size: clamp(12px, 2vw, 18px)",
  "font-weight: 700", "line-height: 1.4", "text-align: center", "white-space: pre-wrap",
  "border-radius: 12px", "border: 1px solid rgba(0,0,0,.2)",
  "box-shadow: 0 2px 4px #0003, inset 0 0 1px red", "opacity: .5",
  "visibility: hidden", "overflow: hidden", "transform: translate(4px, 2px) rotate(15deg)",
  "transition: opacity 200ms ease, transform .3s linear 100ms",
  "animation: spin 1s linear infinite", "content: \"x\"", "--x: 4px",
  "--accent: #3b82f6", "width: var(--x)", "color: var(--accent, blue)",
  "padding: env(safe-area-inset-top, 0px)", "aspect-ratio: 16 / 9", "direction: rtl",
  "text-overflow: ellipsis", "background-image: url(https://example.com/a.png)",
  "border-color: hsl(200 50% 40%)", "grid-template-columns: repeat(2, 1fr)",
  "color: red !important", "width: 100px ! important", "padding: 4px",
  "margin-inline-start: 8px", "inset-inline: 4px 8px", "flex: none",
  "flex-shrink: 0", "font-size: 1.25rem", "letter-spacing: .02em",
  "transform-origin: 50% 50%", "transform: scale(1.2) skewX(3deg)",
  "transition-duration: 120ms", "animation-name: none", "custom-prop: 1px"
};

static const char *const BAD_DECLS[] = {
  "color:", ": red", "width: calc(", "width: calc(100% - )",
  "padding: 1px 2px 3px 4px 5px", "background: rgb(1, 2)", "background: #12",
  "width: 10pixels", "margin: var(--)", "font: 12px/", "content: \"unterminated",
  "width: 1e999px", "height: -0px", "top: +", "left: 1px 2px", "x", "color: ;;;",
  "width: 999999999999999999999999px", "background: linear-gradient(",
  "transform: rotate(deg)", "transform: matrix(1,2)", "opacity: 50%",
  "flex: none !important", "--: 1", "--x:;", "grid-template: [a] 1fr",
  "width: \\31 0px", "padding: 1px\\9", "color: red\\", "content: 'unterminated",
  "inset: calc(1px + (2px * (3px - ", "width: 100% !important !important",
  "url(", "\"", "'", "/* unterminated comment", "hello world", "1: 2: 3",
  "background: radial-gradient(circle at center, red 0%, blue 100%)",
  "margin: 0 auto auto auto auto auto", "padding: 1e3px 2E-2em", "z-index: 1.5",
  "color: rgb(300, -20, 999)", "color: hsl(720 200% 50% / 200%)",
  "font-weight: heavy", "width: attr(data-x)", "height: 100vh", "width: 100dvw"
};

static const char *const TOKENS[] = {
  "color", "background", "width", "height", "padding", "margin", "display", "flex",
  "grid", "position", "top", "left", "right", "bottom", "inset", "calc(", "var(",
  "rgb(", "rgba(", "hsl(", "hsla(", "min(", "max(", "clamp(", "url(",
  "linear-gradient(", "radial-gradient(", "env(", "attr(", ":root", ":hover",
  ":not(", ":is(", ":nth-child(", "#fff", "#123456", "#1234567890abcdef", "red",
  "blue", "transparent", "currentColor", "inherit", "initial", "unset", "revert",
  "0", "1", "12", "-4", "3.5", "1e3", "1e999", "0x10", "50%", "100%", "px", "em",
  "rem", "vw", "vh", "ch", "deg", "s", "ms", "auto", "none", "block", "inline-block",
  "grid", "contents", "hidden", "scroll", "relative", "absolute", "fixed", "sticky",
  "!important", "! important", " ", "  ", "\t", "\n", "\r\n", ";", ":", ",", "(",
  ")", "[", "]", "{", "}", ">", "+", "~", "*", "/", "\\", "|", "^", "$", "=", "\"",
  "'", "/*", "*/", "/* x */", "--x", "--", "@media", "@supports", "@layer",
  "@keyframes", "@font-face", "@import", "and", "not", "only", "screen", "print",
  "min-width:", "max-width:", "prefers-color-scheme:", "(min-width: 600px)",
  "url(x.png)", "1px", "2px 4px", "rotate(45deg)", "translate(1px, 2px)",
  "matrix(1, 0, 0, 1, 0, 0)", "steps(4, end)", "cubic-bezier(0.1, 0.2, 0.3, 0.4)",
  "\\", "\\n", "\\31 ", "\xc3\xa9", "\xe6\x97\xa5\xe6\x9c\xac"
};

static const char *const AT_OPEN[] = {
  "@media (min-width: 600px) {", "@media screen and (max-width: 10em) {",
  "@media (prefers-color-scheme: dark) and (min-height: 400px) {",
  "@supports (display: grid) {", "@supports not (display: nope) {",
  "@layer base {", "@layer a.b, c {", "@keyframes spin {", "@font-face {",
  "@unknown foo {", "@media (min-width: 1px", "@media {", "@supports (", "@",
  "@media (min-width: 100px) and (max-width: 1px) {", "@layer {",
  "@media (min-width: 600px) { @media (max-width: 1200px) {"
};

static const char *const AT_SIMPLE[] = {
  "@layer a, b;", "@import url(\"other.css\");", "@import \"x.css\" screen;",
  "@charset \"utf-8\";", "@namespace svg url(http://www.w3.org/2000/svg);",
  "@unknown foo;", "@media (min-width: 600px);", "@", "@;", "@media;",
  "@supports (display: grid) and (not (display: inline-grid)) { box { display: grid } }",
  "@media (min-width: 100px) and (max-width: 50px) { .a { color: red } }",
  "@media not all and (monochrome) { box { color: red } }",
  "@media (min-resolution: 2dppx), (orientation: landscape) { box { width: 10px } }",
  "@keyframes spin { from { transform: rotate(0deg) } 50% { opacity: .5 } to { transform: rotate(360deg) } }",
  "@font-face { font-family: X; src: url(x.woff2) format(\"woff2\"); }"
};

static const char *const JUNK_CHARS = "{}();:;,>~+*#.[]\"'\\/!@%$&-=_ \t\n";

#define COUNT_OF(a) ((int)(sizeof(a) / sizeof((a)[0])))

static void add_spacing(Buf *b) {
  static const char *const WS[] = { " ", "  ", "\t", "\n", "\r\n", "\f", "" };
  int n = rng_chance(60) ? 1 + rng_range(0, 1) : 0;
  for (int i = 0; i < n; i++) buf_add(b, WS[rng_below(COUNT_OF(WS))]);
}

static void add_junk(Buf *b, int count) {
  for (int i = 0; i < count; i++) buf_addc(b, JUNK_CHARS[rng_below((uint32_t)strlen(JUNK_CHARS))]);
}

static void add_token_soup(Buf *b, int max_tokens) {
  int n = (int)rng_below((uint32_t)(max_tokens + 1));
  for (int i = 0; i < n; i++) buf_add(b, TOKENS[rng_below(COUNT_OF(TOKENS))]);
}

static void add_declaration(Buf *b) {
  int kind = (int)rng_below(100);
  if (kind < 60) buf_add(b, DECLS[rng_below(COUNT_OF(DECLS))]);
  else if (kind < 86) buf_add(b, BAD_DECLS[rng_below(COUNT_OF(BAD_DECLS))]);
  else add_token_soup(b, 6);
}

static void add_declarations(Buf *b, int max_decls) {
  int n = (int)rng_below((uint32_t)(max_decls + 1));
  for (int i = 0; i < n; i++) {
    if (i) {
      int sep = (int)rng_below(100);
      buf_add(b, sep < 72 ? "; " : (sep < 88 ? ";" : " "));
    }
    add_declaration(b);
  }
  if (rng_chance(80)) buf_addc(b, ';');
}

static void add_selector(Buf *b) {
  buf_add(b, SELECTORS[rng_below(COUNT_OF(SELECTORS))]);
  if (rng_chance(15)) {
    buf_add(b, rng_chance(50) ? ", " : ", ");
    buf_add(b, SELECTORS[rng_below(COUNT_OF(SELECTORS))]);
  }
}

static void add_structured_rule(Buf *b) {
  int kind = (int)rng_below(100);
  if (kind < 16) {
    if (rng_chance(35)) {
      int opens = rng_chance(30) ? 2 : 1;
      for (int i = 0; i < opens; i++) buf_add(b, AT_OPEN[rng_below(COUNT_OF(AT_OPEN))]);
      int rules = 1 + (int)rng_below(2);
      for (int i = 0; i < rules; i++) {
        add_selector(b);
        add_spacing(b);
        buf_addc(b, '{');
        add_declarations(b, 3);
        buf_addc(b, '}');
        add_spacing(b);
      }
      for (int i = 0; i < opens; i++) buf_add(b, "}\n");
    } else {
      buf_add(b, AT_SIMPLE[rng_below(COUNT_OF(AT_SIMPLE))]);
      add_spacing(b);
    }
  } else if (kind < 24) {
    add_junk(b, 1 + (int)rng_below(12));
  } else {
    add_selector(b);
    add_spacing(b);
    buf_addc(b, '{');
    add_spacing(b);
    add_declarations(b, 5);
    buf_addc(b, '}');
    add_spacing(b);
  }
}

static void make_structured_sheet(Buf *b) {
  int rules = (int)rng_below(12);
  for (int i = 0; i < rules; i++) add_structured_rule(b);
  if (rng_chance(12)) add_junk(b, 1 + (int)rng_below(8));
}

static void add_printable_bytes(Buf *b, int max_len) {
  int n = (int)rng_below((uint32_t)(max_len + 1));
  for (int i = 0; i < n; i++) buf_addc(b, (char)(32 + rng_below(95)));
}

static void add_raw_bytes(Buf *b, int max_len) {
  int n = (int)rng_below((uint32_t)(max_len + 1));
  for (int i = 0; i < n; i++) {
    unsigned char c = (unsigned char)(1 + rng_below(255));
    buf_addc(b, (char)c);
  }
}

/* ---- corpus of previous stylesheets for mutation ---- */
static char corpus[CORPUS_SIZE][SHEET_CAP];
static int corpus_count = 0;
static int corpus_next = 0;

static void remember_sheet(const char *s) {
  copy_str(corpus[corpus_next], SHEET_CAP, s);
  corpus_next = (corpus_next + 1) % CORPUS_SIZE;
  if (corpus_count < CORPUS_SIZE) corpus_count++;
}

static void make_mutated_sheet(Buf *b) {
  if (corpus_count == 0) {
    make_structured_sheet(b);
    return;
  }
  const char *base = corpus[rng_below((uint32_t)corpus_count)];
  buf_add_n(b, base, strlen(base));
  int edits = 1 + (int)rng_below(6);
  for (int e = 0; e < edits; e++) {
    int op = (int)rng_below(6);
    if (op == 0 && b->len > 0) {
      size_t pos = rng_below((uint32_t)b->len);
      size_t n = 1 + rng_below(8);
      if (pos + n > b->len) n = b->len - pos;
      memmove(b->data + pos, b->data + pos + n, b->len - pos - n + 1);
      b->len -= n;
    } else if (op == 1) {
      size_t pos = rng_below((uint32_t)b->len + 1);
      static const char *const PIECES[] = { "{", "}", ";", "/*", "*/", "\"", "'", "(", ")", "url(", "calc(", "var(--x)", "#id", ".c", "@media (min-width: 1px) {", "color: red;", "\\", "\t", "\n", "!important", "display: flex;" };
      buf_insert(b, pos, PIECES[rng_below(COUNT_OF(PIECES))]);
    } else if (op == 2 && b->len > 0) {
      size_t pos = rng_below((uint32_t)b->len);
      b->data[pos] = JUNK_CHARS[rng_below((uint32_t)strlen(JUNK_CHARS))];
    } else if (op == 3 && b->len > 0) {
      size_t start = rng_below((uint32_t)b->len);
      size_t n = 1 + rng_below(16);
      if (start + n > b->len) n = b->len - start;
      if (n > 0 && start + 2 * n <= (size_t)BUF_CAP) {
        char tmp[32];
        if (n > sizeof(tmp) - 1) n = sizeof(tmp) - 1;
        memcpy(tmp, b->data + start, n);
        tmp[n] = 0;
        buf_insert(b, start, tmp);
      }
    } else if (op == 4 && b->len > 0) {
      b->len = rng_below((uint32_t)b->len);
      b->data[b->len] = 0;
    } else {
      size_t pos = rng_below((uint32_t)b->len + 1);
      buf_insert(b, pos, TOKENS[rng_below(COUNT_OF(TOKENS))]);
    }
  }
}

static void make_sheet(Buf *b, int mode) {
  buf_clear(b);
  switch (mode) {
    case 0: make_structured_sheet(b); break;
    case 1: add_token_soup(b, 90); break;
    case 2:
      if (rng_chance(50)) add_printable_bytes(b, 240);
      else add_raw_bytes(b, 160);
      break;
    case 3: make_mutated_sheet(b); break;
    default: make_structured_sheet(b); break;
  }
  if (b->len == 0 && rng_chance(25)) add_junk(b, 1 + (int)rng_below(6));
}

/* ---- random cases ---- */
typedef struct {
  int count;
  int parent[MAX_NODES];
  char tag[MAX_NODES][20];
  char id[MAX_NODES][28];
  char classes[MAX_NODES][48];
  int attr_count[MAX_NODES];
  char attr_name[MAX_NODES][2][24];
  char attr_value[MAX_NODES][2][40];
  int has_text[MAX_NODES];
  int inline_null[MAX_NODES];
  char inline_style[MAX_NODES][STYLE_CAP];
} TreeSpec;

typedef struct {
  int sheet_count;
  char sheets[MAX_SHEETS][SHEET_CAP];
  float vw;
  float vh;
  TreeSpec tree;
} FuzzCase;

static FuzzCase current;

static const char *const TAG_POOL[] = {
  "box", "row", "column", "div", "span", "a", "p", "img", "button", "input",
  "text", "h1", "ul", "li", "section", "custom-element", "", "BOX", "Box"
};
static const char *const ID_POOL[] = {
  "app", "main", "card-1", "a", "b", "x", "", "123", "id with space", "#hash",
  "very-long-identifier-that-keeps-going-and-going"
};
static const char *const CLASS_POOL[] = {
  "card", "card active", "a b c", "btn btn-primary", "one two", "active",
  "hover", "a.card", "x  y", ""
};
static const char *const ATTR_NAME_POOL[] = {
  "data-x", "data-state", "aria-hidden", "title", "href", "type", "disabled",
  "DATA-X", "Data-State", "role", "tabindex", "class", "id", "style", "attr",
  "a-very-long-attribute-name-exceeding-limits"
};
static const char *const ATTR_VALUE_POOL[] = {
  "1", "a b", "true", "", "on", "off", "0", "hello world", "https://example.com",
  "box", "card active", "value with 'quotes'", "x=y", "0123456789012345678901234567890123456789"
};

static Buf build_buf;

static void build_case(void) {
  memset(&current, 0, sizeof current);
  current.sheet_count = 1 + (int)rng_below(MAX_SHEETS);
  for (int s = 0; s < current.sheet_count; s++) {
    int mode = (int)rng_below(10);
    if (mode < 4) mode = 0;
    else if (mode == 4) mode = 1;
    else if (mode == 5) mode = 2;
    else mode = 3;
    make_sheet(&build_buf, mode);
    copy_str(current.sheets[s], SHEET_CAP, build_buf.data);
    remember_sheet(current.sheets[s]);
  }
  int viewport_kind = (int)rng_below(8);
  if (viewport_kind == 0) {
    current.vw = 0.0f;
    current.vh = 0.0f;
  } else if (viewport_kind == 1) {
    current.vw = -10.0f;
    current.vh = -20.0f;
  } else if (viewport_kind == 2) {
    current.vw = 1e6f;
    current.vh = 1e6f;
  } else {
    current.vw = (float)rng_range(1, 2000);
    current.vh = (float)rng_range(1, 2000);
  }
  current.tree.count = (int)rng_below(MAX_NODES + 1);
  for (int i = 0; i < current.tree.count; i++) {
    current.tree.parent[i] = i == 0 ? -1 : (int)rng_below((uint32_t)i);
    if (rng_chance(10)) current.tree.parent[i] = -1;
    copy_str(current.tree.tag[i], sizeof current.tree.tag[i], TAG_POOL[rng_below(COUNT_OF(TAG_POOL))]);
    copy_str(current.tree.id[i], sizeof current.tree.id[i], ID_POOL[rng_below(COUNT_OF(ID_POOL))]);
    copy_str(current.tree.classes[i], sizeof current.tree.classes[i], CLASS_POOL[rng_below(COUNT_OF(CLASS_POOL))]);
    current.tree.has_text[i] = rng_chance(40) ? 1 : 0;
    current.tree.attr_count[i] = (int)rng_below(4);
    for (int a = 0; a < current.tree.attr_count[i]; a++) {
      const char *name = ATTR_NAME_POOL[rng_below(COUNT_OF(ATTR_NAME_POOL))];
      copy_str(current.tree.attr_name[i][a], sizeof current.tree.attr_name[i][a], name);
      if (rng_chance(8) && strlen(name) > 1) {
        char *p = current.tree.attr_name[i][a];
        for (int c = 0; p[c]; c++) {
          if (p[c] >= 'a' && p[c] <= 'z' && rng_chance(50)) p[c] = (char)(p[c] - 32);
        }
      }
      copy_str(current.tree.attr_value[i][a], sizeof current.tree.attr_value[i][a],
               ATTR_VALUE_POOL[rng_below(COUNT_OF(ATTR_VALUE_POOL))]);
    }
    if (rng_chance(22)) {
      current.tree.inline_null[i] = 1;
    } else {
      buf_clear(&build_buf);
      int kind = (int)rng_below(10);
      if (kind == 0) add_token_soup(&build_buf, 12);
      else if (kind == 1) add_junk(&build_buf, 1 + (int)rng_below(10));
      else add_declarations(&build_buf, 4);
      copy_str(current.tree.inline_style[i], STYLE_CAP, build_buf.data);
    }
  }
}

/* ---- contract checks ---- */
static const char *const QUERY_PROPS[] = {
  "width", "height", "min-width", "max-width", "min-height", "max-height",
  "color", "background", "background-color", "background-image", "display",
  "flex", "flex-direction", "flex-shrink", "gap", "padding",
  "padding-inline-start", "padding-inline-end", "padding-top", "margin",
  "margin-inline-start", "margin-block-start", "margin-block-end", "position",
  "top", "left", "right", "bottom", "inset", "inset-inline-start", "z-index",
  "font-family", "font-size", "font-weight", "line-height", "text-align",
  "white-space", "border-radius", "border", "border-width", "box-shadow",
  "opacity", "visibility", "overflow", "transform", "transform-origin",
  "transition", "animation", "content", "aspect-ratio", "direction",
  "text-overflow", "custom-prop", "--x", "--accent", "--", "unknown-prop", "",
  "color ", "COLOR", "WIDTH", "color:"
};

static uint64_t fnv1a(uint64_t hash, const void *data, size_t len) {
  const unsigned char *p = (const unsigned char *)data;
  for (size_t i = 0; i < len; i++) {
    hash ^= (uint64_t)p[i];
    hash *= 1099511628211ULL;
  }
  return hash;
}

static uint64_t fnv_string(uint64_t hash, const char *s) {
  return fnv1a(hash, s, strlen(s) + 1);
}

static uint64_t fnv_int(uint64_t hash, long value) {
  unsigned long bits = (unsigned long)value;
  unsigned char bytes[sizeof(unsigned long)];
  for (size_t i = 0; i < sizeof(unsigned long); i++) bytes[i] = (unsigned char)((bits >> (8 * i)) & 0xffu);
  return fnv1a(hash, bytes, sizeof bytes);
}

#define HASH_BASIS 1469598103934665603ULL

static void check_style_output(int node, int applied, int cap, uint64_t *hash) {
  char buf[1024];
  int call_cap = cap;
  if (call_cap > (int)sizeof(buf)) call_cap = (int)sizeof(buf);
  int span = call_cap > 0 ? call_cap : 1;
  memset(buf, 'Z', (size_t)span);
  int ret = applied ? hollow_css_get_applied_style(node, buf, call_cap)
                    : hollow_css_get_computed_style(node, buf, call_cap);
  CHECK(ret >= 0, "style output length is non-negative");
  CHECK(call_cap <= 0 || memchr(buf, 0, (size_t)span) != NULL,
        "style output is NUL-terminated within the capacity");
  if (call_cap > 0) {
    size_t len = strlen(buf);
    CHECK(len <= (size_t)call_cap - 1, "style output fits the capacity");
    CHECK((size_t)ret == len, "style return value matches the written length");
    if (hash) {
      *hash = fnv1a(*hash, buf, len + 1);
      *hash = fnv_int(*hash, ret);
    }
  } else {
    CHECK(ret == 0, "zero-capacity style query returns 0");
    CHECK(buf[0] == 'Z', "zero-capacity style query leaves the buffer untouched");
  }
}

static void check_property_output(int node, const char *prop, int cap, uint64_t *hash) {
  char buf[160];
  int call_cap = cap;
  if (call_cap > (int)sizeof(buf)) call_cap = (int)sizeof(buf);
  int span = call_cap > 0 ? call_cap : 1;
  memset(buf, 'Z', (size_t)span);
  int found = hollow_css_get_property(node, prop, buf, call_cap);
  CHECK(found == 0 || found == 1, "get_property returns 0 or 1");
  if (call_cap > 0) {
    CHECK(memchr(buf, 0, (size_t)span) != NULL, "property output is NUL-terminated within the capacity");
    if (found == 0) CHECK(buf[0] == 0, "missing property writes an empty string");
    if (hash) {
      *hash = fnv_string(*hash, prop);
      *hash = fnv_int(*hash, found);
      *hash = fnv_string(*hash, buf);
    }
  } else {
    CHECK(found == 0, "zero-capacity property query returns 0");
  }
}

static void check_diagnostic_output(int cap, uint64_t *hash) {
  char buf[256];
  int call_cap = cap;
  if (call_cap > (int)sizeof(buf)) call_cap = (int)sizeof(buf);
  if (call_cap <= 0) call_cap = 0;
  int span = call_cap > 0 ? call_cap : 1;
  memset(buf, 'Z', (size_t)span);
  int ret = hollow_css_get_diagnostic(buf, call_cap);
  if (call_cap <= 0) {
    CHECK(ret == 0, "zero-capacity diagnostic query returns 0");
    CHECK(buf[0] == 'Z', "zero-capacity diagnostic query leaves the buffer untouched");
    return;
  }
  CHECK(ret >= 0, "diagnostic length is non-negative");
  CHECK(memchr(buf, 0, (size_t)span) != NULL, "diagnostic is NUL-terminated within the capacity");
  size_t len = strlen(buf);
  CHECK(len <= (size_t)call_cap - 1, "diagnostic fits the capacity");
  size_t expected = (size_t)ret < (size_t)call_cap ? (size_t)ret : (size_t)call_cap - 1;
  CHECK(len == expected, "diagnostic truncation matches the capacity");
  if (hash) {
    *hash = fnv_string(*hash, buf);
    *hash = fnv_int(*hash, ret);
  }
}

static void check_invalid_arguments(int count) {
  char buf[64];
  memset(buf, 0, sizeof buf);
  CHECK(hollow_css_get_property(-1, "width", buf, (int)sizeof buf) == 0, "negative node index is rejected");
  CHECK(hollow_css_get_property(count, "width", buf, (int)sizeof buf) == 0, "out-of-range node index is rejected");
  CHECK(hollow_css_get_property(1000, "width", buf, (int)sizeof buf) == 0, "large node index is rejected");
  CHECK(hollow_css_get_property(0, NULL, buf, (int)sizeof buf) == 0, "NULL property is rejected");
  CHECK(hollow_css_get_property(0, "width", NULL, 64) == 0, "NULL property output is rejected");
  CHECK(hollow_css_get_property(0, "width", buf, 0) == 0, "zero property capacity is rejected");
  CHECK(hollow_css_get_property(0, "width", buf, -7) == 0, "negative property capacity is rejected");
  CHECK(hollow_css_get_computed_style(-1, buf, (int)sizeof buf) == 0, "negative node computed style is rejected");
  CHECK(hollow_css_get_computed_style(count, buf, (int)sizeof buf) == 0, "out-of-range node computed style is rejected");
  CHECK(hollow_css_get_computed_style(0, NULL, 64) == 0, "NULL computed style output is rejected");
  CHECK(hollow_css_get_computed_style(0, buf, 0) == 0, "zero computed style capacity is rejected");
  CHECK(hollow_css_get_computed_style(0, buf, -1) == 0, "negative computed style capacity is rejected");
  CHECK(hollow_css_get_applied_style(-1, buf, (int)sizeof buf) == 0, "negative node applied style is rejected");
  CHECK(hollow_css_get_applied_style(count, buf, (int)sizeof buf) == 0, "out-of-range node applied style is rejected");
  CHECK(hollow_css_get_applied_style(0, NULL, 64) == 0, "NULL applied style output is rejected");
  CHECK(hollow_css_get_applied_style(0, buf, 0) == 0, "zero applied style capacity is rejected");
  CHECK(hollow_css_get_diagnostic(NULL, 64) == 0, "NULL diagnostic output is rejected");
  CHECK(hollow_css_get_diagnostic(buf, 0) == 0, "zero diagnostic capacity is rejected");
  CHECK(hollow_css_get_diagnostic(buf, -1) == 0, "negative diagnostic capacity is rejected");
  CHECK(hollow_css_add_stylesheet(NULL) == 0, "NULL stylesheet is rejected");
  CHECK(hollow_css_set_text_content(-1, 1) == 0, "negative text content index is rejected");
  CHECK(hollow_css_set_text_content(count, 1) == 0, "out-of-range text content index is rejected");
  CHECK(hollow_css_set_attribute(-1, "a", "b") == 0, "negative attribute index is rejected");
  CHECK(hollow_css_set_attribute(count, "a", "b") == 0, "out-of-range attribute index is rejected");
  CHECK(hollow_css_set_node(-1, -1, "box", "", "", "") == 0, "negative node index is rejected");
  CHECK(hollow_css_set_node(count, -1, "box", "", "", "") == 0, "out-of-range node index is rejected");
  if (count > 0) {
    CHECK(hollow_css_set_node(0, 0, "box", "", "", "") == 0, "self-parent node is rejected");
    CHECK(hollow_css_set_node(0, -2, "box", "", "", "") == 0, "parent below -1 is rejected");
    CHECK(hollow_css_set_attribute(0, NULL, "value") == 0, "NULL attribute name is rejected");
    CHECK(hollow_css_set_attribute(0, "name", NULL) == 0, "NULL attribute value is rejected");
  }
  if (count > 1) {
    CHECK(hollow_css_set_node(1, 1, "box", "", "", "") == 0, "forward parent is rejected");
    CHECK(hollow_css_set_node(0, 1, "box", "", "", "") == 0, "parent after child index is rejected");
  }
}

static void check_node_outputs(int count, uint64_t *hashes, int *hash_count) {
  for (int i = 0; i < count; i++) {
    uint64_t hash = HASH_BASIS;
    CHECK(hollow_css_get_node_count() == count, "node count is stable");
    check_style_output(i, 0, 8192, &hash);
    check_style_output(i, 1, 8192, &hash);
    for (int p = 0; p < COUNT_OF(QUERY_PROPS); p++) {
      check_property_output(i, QUERY_PROPS[p], 256, &hash);
    }
    hashes[(*hash_count)++] = hash;
  }
  for (int n = 0; n < 4 && count > 0; n++) {
    static const int CAPS[4] = { 1, 5, 64, 512 };
    int call_cap = CAPS[n];
    uint64_t hash = HASH_BASIS;
    int applied = n % 2;
    int node = (n * 5 + 3) % count;
    check_style_output(node, applied, call_cap, &hash);
    hashes[(*hash_count)++] = hash;
    const char *prop = QUERY_PROPS[(n * 17 + 5) % COUNT_OF(QUERY_PROPS)];
    check_property_output((n * 3 + 1) % count, prop, call_cap < 24 ? call_cap : 24, &hash);
    hashes[(*hash_count)++] = hash;
  }
  {
    uint64_t hash = HASH_BASIS;
    check_style_output(0, 0, 0, &hash);
    check_style_output(0, 1, 0, &hash);
    hashes[(*hash_count)++] = hash;
  }
}

static int apply_case(uint64_t *hashes, int max_hashes) {
  int hash_count = 0;
  CHECK(max_hashes >= MAX_NODES * 8 + 64, "hash buffer large enough");
  hollow_css_reset();
  CHECK(hollow_css_get_node_count() == 0, "reset clears the tree");
  CHECK(hollow_css_begin_tree(-1) == 0, "negative node count is rejected");
  hollow_css_set_viewport(current.vw, current.vh);
  check_invalid_arguments(0);
  for (int s = 0; s < current.sheet_count; s++) {
    int added = hollow_css_add_stylesheet(current.sheets[s]);
    CHECK(added >= 0, "add_stylesheet returns a non-negative rule count");
    CHECK(added <= CSS_MAX_RULES, "add_stylesheet respects CSS_MAX_RULES");
    hashes[hash_count++] = fnv_int(HASH_BASIS, added);
  }
  int count = current.tree.count;
  CHECK(hollow_css_begin_tree(count) == 1, "begin_tree accepts a non-negative count");
  CHECK(hollow_css_get_node_count() == count, "node count reflects begin_tree");
  check_invalid_arguments(count);
  for (int i = 0; i < count; i++) {
    const TreeSpec *t = &current.tree;
    int ok = hollow_css_set_node(i, t->parent[i], t->tag[i], t->id[i], t->classes[i],
                                 t->inline_null[i] ? NULL : t->inline_style[i]);
    CHECK(ok == 1, "set_node accepts valid in-range nodes");
    for (int a = 0; a < t->attr_count[i]; a++) {
      int attr_ok = hollow_css_set_attribute(i, t->attr_name[i][a], t->attr_value[i][a]);
      CHECK(attr_ok == 0 || attr_ok == 1, "set_attribute returns 0 or 1");
      hashes[hash_count++] = fnv_int(HASH_BASIS, attr_ok);
    }
    CHECK(hollow_css_set_text_content(i, t->has_text[i]) == 1, "set_text_content accepts in-range nodes");
  }
  CHECK(hollow_css_compute() == 1, "compute succeeds");
  CHECK(hollow_css_get_node_count() == count, "compute keeps the node count");

  uint64_t diag_hash = HASH_BASIS;
  for (int n = 0; n < 4; n++) {
    static const int CAPS[4] = { 1, 2, 16, 256 };
    check_diagnostic_output(CAPS[n], &diag_hash);
  }
  hashes[hash_count++] = diag_hash;

  /* Idempotent compute: recomputing without touching inputs changes nothing. */
  uint64_t first[MAX_NODES + 16];
  int first_count = 0;
  uint64_t second[MAX_NODES + 16];
  int second_count = 0;
  uint64_t first_diag = HASH_BASIS;
  uint64_t second_diag = HASH_BASIS;
  check_node_outputs(count, first, &first_count);
  for (int n = 0; n < 4; n++) {
    static const int CAPS[4] = { 1, 2, 16, 256 };
    check_diagnostic_output(CAPS[n], &first_diag);
  }
  CHECK(hollow_css_compute() == 1, "second compute succeeds");
  check_node_outputs(count, second, &second_count);
  for (int n = 0; n < 4; n++) {
    static const int CAPS[4] = { 1, 2, 16, 256 };
    check_diagnostic_output(CAPS[n], &second_diag);
  }
  CHECK(first_count == second_count, "recompute keeps the node output count");
  CHECK(first_diag == second_diag, "recompute keeps diagnostics identical");
  for (int i = 0; i < first_count; i++) {
    CHECK(first[i] == second[i], "recompute keeps node outputs identical");
  }
  for (int i = 0; i < first_count && i < max_hashes; i++) hashes[hash_count++] = first[i];
  hashes[hash_count++] = first_diag;
  return hash_count;
}

int main(int argc, char **argv) {
  long iterations = 300;
  const char *env_iters = getenv("FUZZ_CSS_ITERS");
  const char *env_seed = getenv("FUZZ_CSS_SEED");
  if (env_iters && *env_iters) iterations = strtol(env_iters, NULL, 10);
  if (env_seed && *env_seed) fuzz_seed = strtoull(env_seed, NULL, 10);
  if (argc > 1) iterations = strtol(argv[1], NULL, 10);
  if (argc > 2) fuzz_seed = strtoull(argv[2], NULL, 10);
  if (iterations < 0) iterations = 0;

  buf_init(&build_buf);
  rng_seed(fuzz_seed);

  for (fuzz_iteration = 0; fuzz_iteration < iterations; fuzz_iteration++) {
    build_case();
    uint64_t first[MAX_NODES * 8 + 64];
    uint64_t second[MAX_NODES * 8 + 64];
    int first_count = apply_case(first, COUNT_OF(first));

    /* Same inputs after a full reset must produce byte-identical outputs. */
    int second_count = apply_case(second, COUNT_OF(second));
    CHECK(first_count == second_count, "replay after reset keeps the output count");
    for (int i = 0; i < first_count; i++) {
      CHECK(first[i] == second[i], "replay after reset keeps outputs identical");
    }
  }

  buf_free(&build_buf);
  hollow_css_reset();
  printf("fuzz-css: %ld iterations, %ld checks, seed %llu\n", iterations, fuzz_checks,
         (unsigned long long)fuzz_seed);
  return 0;
}
