#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../Core/common/hollow_css.c"

static int passed = 0;

static void expect_prop(int node, const char *prop, const char *expected) {
  char buf[256] = {0};
  int found = hollow_css_get_property(node, prop, buf, (int)sizeof(buf));
  if (!found || strcmp(buf, expected) != 0) {
    fprintf(stderr, "FAIL node %d %s: expected \"%s\", got \"%s\" (found=%d)\n",
            node, prop, expected, buf, found);
    exit(1);
  }
  passed++;
}

static void expect_prop_px(int node, const char *prop, float expected) {
  char buf[256] = {0};
  int found = hollow_css_get_property(node, prop, buf, (int)sizeof(buf));
  if (!found) {
    fprintf(stderr, "FAIL node %d %s: expected %.4fpx, property missing\n", node, prop, expected);
    exit(1);
  }
  char *end = NULL;
  float actual = strtof(buf, &end);
  if (end == buf || fabsf(actual - expected) > 0.01f) {
    fprintf(stderr, "FAIL node %d %s: expected %.4fpx, got \"%s\"\n", node, prop, expected, buf);
    exit(1);
  }
  passed++;
}

static void expect_missing(int node, const char *prop) {
  char buf[256] = {0};
  int found = hollow_css_get_property(node, prop, buf, (int)sizeof(buf));
  if (found) {
    fprintf(stderr, "FAIL node %d %s: expected missing, got \"%s\"\n", node, prop, buf);
    exit(1);
  }
  passed++;
}

static void expect_applied(int node, const char *fragment, int present) {
  char buf[512] = {0};
  hollow_css_get_applied_style(node, buf, (int)sizeof(buf));
  int found = strstr(buf, fragment) != NULL;
  if (found != present) {
    fprintf(stderr, "FAIL node %d applied style: expected %s \"%s\", got \"%s\"\n",
            node, present ? "to contain" : "not to contain", fragment, buf);
    exit(1);
  }
  passed++;
}

static void test_hex_and_modern_colors(void) {
  hollow_css_reset();
  hollow_css_set_viewport(800, 600);
  hollow_css_add_stylesheet(
    ".a { color: #000; background-color: #0fa8; border-color: #AABBCC; }"
    ".b { color: rgb(255 0 0 / 50%); background-color: hsl(120deg 100% 50%); border-color: hwb(0 0% 0%); }"
    ".c { color: hsl(0.5turn 100% 50%); background-color: rgba(10, 20, 30, 0.5); border-color: crimson; }"
    ".d { color: rgb(100%, 0%, 0%); background-color: transparent; }"
    ".e { color: #123; border-color: currentColor; }"
  );
  hollow_css_begin_tree(5);
  hollow_css_set_node(0, -1, "div", "", "a", "");
  hollow_css_set_node(1, -1, "div", "", "b", "");
  hollow_css_set_node(2, -1, "div", "", "c", "");
  hollow_css_set_node(3, -1, "div", "", "d", "");
  hollow_css_set_node(4, -1, "div", "", "e", "");
  hollow_css_compute();

  expect_prop(0, "color", "#000000");
  expect_prop(0, "background-color", "#00ffaa88");
  expect_prop(0, "border-color", "#aabbcc");

  expect_prop(1, "color", "#ff000080");
  expect_prop(1, "background-color", "#00ff00");
  expect_prop(1, "border-color", "#ff0000");

  expect_prop(2, "color", "#00ffff");
  expect_prop(2, "background-color", "#0a141e80");
  expect_prop(2, "border-color", "#dc143c");

  expect_prop(3, "color", "#ff0000");
  expect_prop(3, "background-color", "#00000000");

  expect_prop(4, "color", "#112233");
  expect_prop(4, "border-color", "#112233");
}

static void test_comments_case_and_important(void) {
  hollow_css_reset();
  hollow_css_set_viewport(800, 600);
  hollow_css_add_stylesheet(
    "/* top comment */"
    ".box { /* before prop */ COLOR: #111 ! IMPORTANT; background-color: #222; border-color: /* mid */ #444; --MyVar: 18px; font-size: var(--MyVar); }"
    ".box { color: #999; background-color: #333; }"
  );
  hollow_css_begin_tree(1);
  hollow_css_set_node(0, -1, "div", "", "box", "");
  hollow_css_compute();

  expect_prop(0, "color", "#111111");
  expect_prop(0, "background-color", "#333333");
  expect_prop(0, "border-color", "#444444");
  expect_prop_px(0, "font-size", 18.0f);
}

static void test_shorthands(void) {
  hollow_css_reset();
  hollow_css_set_viewport(800, 600);
  hollow_css_add_stylesheet(
    ".s {"
    "  padding: 4px 8px 12px;"
    "  margin: 2px 6px;"
    "  border-width: 1px 2px 3px 4px;"
    "  border: 2px solid rgb(255 0 0);"
    "  overflow: hidden auto;"
    "  gap: 5px 10px;"
    "  flex: 2 0 120px;"
    "}"
  );
  hollow_css_begin_tree(1);
  hollow_css_set_node(0, -1, "div", "", "s", "");
  hollow_css_compute();

  expect_prop_px(0, "padding-top", 4.0f);
  expect_prop_px(0, "padding-right", 8.0f);
  expect_prop_px(0, "padding-bottom", 12.0f);
  expect_prop_px(0, "padding-left", 8.0f);

  expect_prop_px(0, "margin-top", 2.0f);
  expect_prop_px(0, "margin-right", 6.0f);
  expect_prop_px(0, "margin-bottom", 2.0f);
  expect_prop_px(0, "margin-left", 6.0f);

  expect_prop_px(0, "border-top-width", 1.0f);
  expect_prop_px(0, "border-right-width", 2.0f);
  expect_prop_px(0, "border-bottom-width", 3.0f);
  expect_prop_px(0, "border-left-width", 4.0f);
  expect_prop_px(0, "border-width", 2.0f);
  expect_prop(0, "border-color", "#ff0000");

  expect_prop(0, "overflow-x", "hidden");
  expect_prop(0, "overflow-y", "auto");
  expect_prop_px(0, "row-gap", 5.0f);
  expect_prop_px(0, "column-gap", 10.0f);
  expect_prop(0, "flex", "2");
  expect_prop(0, "flex-shrink", "0");
  expect_prop_px(0, "flex-basis", 120.0f);
}

static void test_selectors_and_specificity(void) {
  hollow_css_reset();
  hollow_css_set_viewport(800, 600);
  hollow_css_add_stylesheet(
    ":where(#hero, .fallback) { color: #111111; }"
    ".card { color: #222222; }"
    "div:is(.item, .other):nth-child(2n+1) { background-color: #333333; }"
    "div:nth-child(even) { background-color: #444444; }"
    "div:not(.skip, .hidden) { opacity: 0.9; }"
    "span:first-of-type { font-weight: 700; }"
    "span:last-of-type { font-style: italic; }"
    "[data-role=\"BTN\" i] { cursor: pointer; }"
    "div:empty { display: none; }"
  );
  hollow_css_begin_tree(7);
  hollow_css_set_node(0, -1, "div", "hero", "card", "");
  hollow_css_set_node(1, 0, "div", "", "item", "");
  hollow_css_set_node(2, 0, "div", "", "skip", "");
  hollow_css_set_node(3, 0, "span", "", "first", "");
  hollow_css_set_node(4, 0, "span", "", "second", "");
  hollow_css_set_attribute(4, "data-role", "btn");
  hollow_css_set_node(5, 0, "div", "", "empty-box", "");
  hollow_css_set_node(6, 0, "div", "", "text-box", "");
  hollow_css_set_text_content(6, 1);
  hollow_css_compute();

  /* :where(#hero) has 0 specificity, so .card wins */
  expect_prop(0, "color", "#222222");
  /* node 1 is 1st child (odd) */
  expect_prop(1, "background-color", "#333333");
  expect_prop(1, "opacity", "0.9");
  /* node 2 is 2nd child (even) and has .skip */
  expect_prop(2, "background-color", "#444444");
  expect_missing(2, "opacity");
  /* span of-type */
  expect_prop(3, "font-weight", "700");
  expect_missing(3, "font-style");
  expect_prop(4, "font-style", "italic");
  expect_prop(4, "cursor", "pointer");
  /* empty, but a node with text content is not :empty */
  expect_prop(5, "display", "none");
  expect_missing(6, "display");
}

static void test_math_and_at_rules(void) {
  hollow_css_reset();
  hollow_css_set_viewport(1000, 500);
  hollow_css_add_stylesheet(
    "@layer base, app;"
    "@media (min-width: 800px) and (orientation: landscape) { .m { width: calc(-20px + 10vw + 40px); } }"
    "@media (max-width: 400px) { .m { width: 10px; } }"
    "@supports (display: flex) { .sup { display: flex; } }"
    "@supports (display: grid) { .sup { color: #ff0000; } }"
    "@supports not (display: grid) { .sup { background-color: #00ff00; } }"
    ".cl { height: clamp(-10px, 20vh, 80px); margin-left: min(-5px, 10px); }"
  );
  hollow_css_begin_tree(3);
  hollow_css_set_node(0, -1, "div", "", "m", "");
  hollow_css_set_node(1, -1, "div", "", "sup", "");
  hollow_css_set_node(2, -1, "div", "", "cl", "");
  hollow_css_compute();

  expect_prop_px(0, "width", 120.0f);
  expect_prop(1, "display", "flex");
  expect_missing(1, "color");
  expect_prop(1, "background-color", "#00ff00");
  expect_prop_px(2, "height", 80.0f);
  expect_prop_px(2, "margin-left", -5.0f);
}

static void test_compact_keys_and_arena_growth(void) {
  hollow_css_reset();
  hollow_css_set_viewport(800, 600);
  hollow_css_add_stylesheet(
    ".p .k { font-weight: 700; }"
    "div.only { background-color: #111111; }"
    "#hero { border-color: #222222; }"
    ".leaf { opacity: 0.5; }"
  );
  int count = 300;
  hollow_css_begin_tree(count);
  char style[900];
  char pad[201];
  memset(pad, 'x', sizeof(pad) - 1);
  pad[sizeof(pad) - 1] = 0;
  for (int i = 0; i < count; i++) {
    if (i == 0) snprintf(style, sizeof(style), "color: #abcdef; --p: %s;", pad);
    else snprintf(style, sizeof(style), "color: inherit; --p: %s;", pad);
    const char *classes = "n";
    if (i == 0) classes = "p";
    else if (i == 1) classes = "k only";
    else if (i == count - 1) classes = "leaf";
    hollow_css_set_node(i, i == 0 ? -1 : i - 1, "div", i == 1 ? "hero" : "", classes, style);
  }
  hollow_css_compute();

  expect_prop(1, "font-weight", "700");
  expect_prop(1, "background-color", "#111111");
  expect_prop(1, "border-color", "#222222");
  expect_prop(1, "color", "#abcdef");
  expect_prop(count - 1, "color", "#abcdef");
  expect_prop(count - 1, "opacity", "0.5");
}

static void test_applied_style_only_includes_runtime_overrides(void) {
  hollow_css_reset();
  hollow_css_set_viewport(800, 600);
  hollow_css_add_stylesheet(
    ".parent { color: red; text-align: center; background-color: #111111; --gap: 4px; }"
  );
  hollow_css_begin_tree(3);
  hollow_css_set_node(0, -1, "div", "", "parent", "background-color: #222222; width: 200px;");
  hollow_css_set_node(1, 0, "div", "", "", "width: 10px;");
  hollow_css_set_node(2, 0, "div", "", "", "color: rgb(0, 0, 255); width: var(--gap);");
  hollow_css_compute();

  /* Rules are overridden by inline style, so the inline value stays as-is. */
  expect_applied(0, "background-color=", 0);
  expect_applied(0, "width=200px", 0);
  expect_applied(0, "color=#ff0000", 1);
  expect_applied(0, "text-align=center", 1);
  expect_applied(0, "--gap", 0);

  /* Untouched inline style is skipped, but inherited rule values are kept. */
  expect_applied(1, "width=10px", 0);
  expect_applied(1, "color=#ff0000", 1);
  expect_applied(1, "text-align=center", 1);

  /* Inline values changed by normalization or var() are sent to the runtime. */
  expect_applied(2, "color=#0000ff", 1);
  expect_applied(2, "width=4px", 1);
}

static void test_transforms(void) {
  hollow_css_reset();
  hollow_css_set_viewport(800, 600);
  hollow_css_add_stylesheet(
    ".t { transform: rotate(15deg) scale(1.2); transform-origin: left top; }"
    ".u { transform: translateX(10px); }"
    "@supports (transform: rotate(1deg)) { .s { transform: rotate(1deg); } }"
  );
  hollow_css_begin_tree(4);
  hollow_css_set_node(0, -1, "div", "", "t", "");
  hollow_css_set_node(1, 0, "div", "", "", "");
  hollow_css_set_node(2, 0, "div", "", "u", "transform: translate(20px, 30px);");
  hollow_css_set_node(3, -1, "div", "", "s", "");
  hollow_css_compute();

  expect_prop(0, "transform", "rotate(15deg) scale(1.2)");
  expect_prop(0, "transform-origin", "left top");
  expect_applied(0, "transform=rotate(15deg) scale(1.2)", 1);
  expect_applied(0, "transform-origin=left top", 1);
  /* transform is not an inherited property. */
  expect_missing(1, "transform");
  expect_missing(1, "transform-origin");
  /* Inline style overrides the class rule; untouched inline values are
     already in the JS props, so they are not sent back through the applied style. */
  expect_prop(2, "transform", "translate(20px, 30px)");
  expect_applied(2, "transform=", 0);
  /* @supports recognizes transform as a supported property. */
  expect_prop(3, "transform", "rotate(1deg)");
}

static void test_range_media_logical_and_transitions(void) {
  hollow_css_reset();
  hollow_css_set_viewport(1000, 500);
  hollow_css_add_stylesheet(
    "@media (width >= 800px) { .range { width: 50px; } }"
    "@media (width < 800px) { .range { width: 10px; } }"
    "@media (768px <= width <= 1024px) { .r2 { height: 80px; } }"
    "@media (height > 600px) { .r2 { color: red; } }"
    "@media (min-width: 900px) and (max-width: 1100px) { .r3 { width: 30px; } }"
    "@supports (display: contents) { .sup { display: contents; } }"
    ".log {"
    "  padding-inline: 4px 10px;"
    "  margin-block: 6px;"
    "  inset: 1px 2px;"
    "  inset-inline-start: 12px;"
    "  direction: rtl;"
    "  transition: opacity 200ms ease, transform 0.3s linear 100ms;"
    "}"
  );
  hollow_css_begin_tree(5);
  hollow_css_set_node(0, -1, "div", "", "range", "");
  hollow_css_set_node(1, -1, "div", "", "r2", "");
  hollow_css_set_node(2, -1, "div", "", "r3", "");
  hollow_css_set_node(3, -1, "div", "", "log", "");
  hollow_css_set_node(4, 0, "div", "", "sup", "");
  hollow_css_compute();

  expect_prop_px(0, "width", 50.0f);
  expect_prop_px(1, "height", 80.0f);
  expect_missing(1, "color");
  expect_prop_px(2, "width", 30.0f);
  expect_prop(4, "display", "contents");

  expect_prop_px(3, "padding-inline-start", 4.0f);
  expect_prop_px(3, "padding-inline-end", 10.0f);
  expect_prop_px(3, "margin-block-start", 6.0f);
  expect_prop_px(3, "margin-block-end", 6.0f);
  expect_prop_px(3, "top", 1.0f);
  expect_prop_px(3, "right", 2.0f);
  expect_prop_px(3, "bottom", 1.0f);
  expect_prop_px(3, "left", 2.0f);
  expect_prop_px(3, "inset-inline-start", 12.0f);
  expect_prop(3, "direction", "rtl");
  expect_prop(3, "transition", "opacity 200ms ease, transform 0.3s linear 100ms");

  expect_applied(3, "padding-inline-start=4px", 1);
  expect_applied(3, "margin-block-start=6px", 1);
  expect_applied(3, "inset-inline-start=12px", 1);
  expect_applied(3, "direction=rtl", 1);
  expect_applied(3, "transition=opacity 200ms ease, transform 0.3s linear 100ms", 1);
}

int main(void) {
  test_hex_and_modern_colors();
  test_comments_case_and_important();
  test_shorthands();
  test_selectors_and_specificity();
  test_math_and_at_rules();
  test_compact_keys_and_arena_growth();
  test_applied_style_only_includes_runtime_overrides();
  test_transforms();
  test_range_media_logical_and_transitions();
  printf("css-native: %d assertions passed\n", passed);
  return 0;
}
