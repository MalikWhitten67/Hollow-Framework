#ifndef HOLLOW_QUICKJS_STUB_BACKEND_H
#define HOLLOW_QUICKJS_STUB_BACKEND_H

/*
 * Headless backend used only by test/quickjs-harness.c.
 *
 * It links the real Core/common/hollow_core.c + hollow_css.c (shared command
 * queue, input queues and CSS engine) and replaces the 20 platform-specific
 * Hollow ABI exports with a recorder that snapshots every submitted frame.
 * Nothing here is compiled into the desktop or Android libraries.
 */
#include "../Core/hollow.h"

void stub_reset_state(void);
void stub_begin_session(int width, int height, float scale);

int stub_is_running(void);
int stub_frame_count(void);
int stub_frame_length(void);
const HollowCommand *stub_frame_command(int index);

/* Input injection, in logical pixels / Windows virtual-key codes. */
void stub_tap(float logical_x, float logical_y);
void stub_key(int type, int key_code, int modifiers, int repeat, unsigned int codepoint);

#endif /* HOLLOW_QUICKJS_STUB_BACKEND_H */
