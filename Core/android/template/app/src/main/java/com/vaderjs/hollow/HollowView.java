package com.vaderjs.hollow;

import android.content.Context;
import android.text.InputType;
import android.view.GestureDetector;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.inputmethod.BaseInputConnection;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputMethodManager;

/**
 * Hosts the Hollow ANativeWindow surface and forwards touch, hardware-key and
 * soft-keyboard (IME) input into the native backend.
 *
 * Touch actions use Hollow's JNI constants:
 *   0 = down, 1 = move, 2 = up, 3 = cancel
 * Long-press shows the soft keyboard; Back hides it.
 */
final class HollowView extends SurfaceView implements SurfaceHolder.Callback {
    private final GestureDetector gestureDetector;
    private final float density;

    HollowView(Context context) {
        super(context);
        density = context.getResources().getDisplayMetrics().density;
        setFocusable(true);
        setFocusableInTouchMode(true);
        setWillNotDraw(true);
        getHolder().addCallback(this);

        gestureDetector = new GestureDetector(context, new GestureDetector.SimpleOnGestureListener() {
            @Override
            public boolean onDown(MotionEvent e) {
                return true;
            }

            @Override
            public void onLongPress(MotionEvent e) {
                showKeyboard();
            }
        });
    }

    float density() {
        return density;
    }

    // ----- Surface lifecycle -------------------------------------------------

    @Override
    public void surfaceCreated(SurfaceHolder holder) {
        HollowNative.nativeAttachSurface(holder.getSurface(), Math.max(1, getWidth()),
                Math.max(1, getHeight()), density);
    }

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        if (width > 0 && height > 0) {
            HollowNative.nativeResizeSurface(width, height, density);
        }
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        HollowNative.nativeDetachSurface();
    }

    // ----- Touch -------------------------------------------------------------

    @Override
    public boolean onTouchEvent(MotionEvent event) {
        gestureDetector.onTouchEvent(event);
        int action;
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                action = 0;
                requestFocus();
                break;
            case MotionEvent.ACTION_MOVE:
                action = 1;
                break;
            case MotionEvent.ACTION_UP:
                action = 2;
                break;
            case MotionEvent.ACTION_CANCEL:
                action = 3;
                break;
            default:
                return true;
        }
        HollowNative.nativeTouch(action, event.getX(), event.getY());
        return true;
    }

    // ----- Hardware keyboard -------------------------------------------------

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        return handleKeyEvent(event, true) || super.onKeyDown(keyCode, event);
    }

    @Override
    public boolean onKeyUp(int keyCode, KeyEvent event) {
        return handleKeyEvent(event, false) || super.onKeyUp(keyCode, event);
    }

    private boolean handleKeyEvent(KeyEvent event, boolean includeText) {
        int action = event.getAction();
        if (action != KeyEvent.ACTION_DOWN && action != KeyEvent.ACTION_UP) return false;
        int vk = mapKeyCode(event.getKeyCode());
        boolean down = action == KeyEvent.ACTION_DOWN;

        if (vk != 0) {
            int modifiers = modifiersOf(event);
            int repeat = event.getRepeatCount() > 0 ? 1 : 0;
            HollowNative.nativeKey(down ? 1 : 2, vk, modifiers, repeat, 0);
        }
        if (down && includeText && (modifiersOf(event) & (2 | 4 | 8)) == 0) {
            int unicode = event.getUnicodeChar();
            if (unicode > 0) HollowNative.nativeText(unicode);
        }
        return vk != 0;
    }

    private static int modifiersOf(KeyEvent event) {
        int modifiers = 0;
        if (event.isShiftPressed()) modifiers |= 1;
        if (event.isCtrlPressed()) modifiers |= 2;
        if (event.isAltPressed()) modifiers |= 4;
        if (event.isMetaPressed()) modifiers |= 8;
        return modifiers;
    }

    /** Maps Android key codes onto the Windows-style virtual keys the shared
     *  keyboard layer (runtime/keyboard.ts) already normalizes. */
    static int mapKeyCode(int keyCode) {
        if (keyCode >= KeyEvent.KEYCODE_A && keyCode <= KeyEvent.KEYCODE_Z) {
            return 0x41 + (keyCode - KeyEvent.KEYCODE_A);
        }
        if (keyCode >= KeyEvent.KEYCODE_0 && keyCode <= KeyEvent.KEYCODE_9) {
            return 0x30 + (keyCode - KeyEvent.KEYCODE_0);
        }
        switch (keyCode) {
            case KeyEvent.KEYCODE_DEL: return 0x08;
            case KeyEvent.KEYCODE_TAB: return 0x09;
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_NUMPAD_ENTER: return 0x0D;
            case KeyEvent.KEYCODE_SHIFT_LEFT:
            case KeyEvent.KEYCODE_SHIFT_RIGHT: return 0x10;
            case KeyEvent.KEYCODE_CTRL_LEFT:
            case KeyEvent.KEYCODE_CTRL_RIGHT: return 0x11;
            case KeyEvent.KEYCODE_ALT_LEFT:
            case KeyEvent.KEYCODE_ALT_RIGHT: return 0x12;
            case KeyEvent.KEYCODE_ESCAPE: return 0x1B;
            case KeyEvent.KEYCODE_SPACE: return 0x20;
            case KeyEvent.KEYCODE_PAGE_UP: return 0x21;
            case KeyEvent.KEYCODE_PAGE_DOWN: return 0x22;
            case KeyEvent.KEYCODE_MOVE_END: return 0x23;
            case KeyEvent.KEYCODE_MOVE_HOME: return 0x24;
            case KeyEvent.KEYCODE_DPAD_LEFT: return 0x25;
            case KeyEvent.KEYCODE_DPAD_UP: return 0x26;
            case KeyEvent.KEYCODE_DPAD_RIGHT: return 0x27;
            case KeyEvent.KEYCODE_DPAD_DOWN: return 0x28;
            case KeyEvent.KEYCODE_INSERT: return 0x2D;
            case KeyEvent.KEYCODE_FORWARD_DEL: return 0x2E;
            case KeyEvent.KEYCODE_META_LEFT:
            case KeyEvent.KEYCODE_META_RIGHT: return 0x5B;
            default: return 0;
        }
    }

    // ----- Soft keyboard / IME -----------------------------------------------

    @Override
    public boolean onCheckIsTextEditor() {
        return true;
    }

    @Override
    public InputConnection onCreateInputConnection(EditorInfo outAttrs) {
        outAttrs.inputType = InputType.TYPE_CLASS_TEXT
                | InputType.TYPE_TEXT_FLAG_MULTI_LINE
                | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS;
        outAttrs.imeOptions = EditorInfo.IME_ACTION_NONE | EditorInfo.IME_FLAG_NO_FULLSCREEN;
        outAttrs.initialCapsMode = 0;

        return new BaseInputConnection(this, true) {
            @Override
            public boolean commitText(CharSequence text, int newCursorPosition) {
                if (text != null) {
                    for (int i = 0; i < text.length(); ) {
                        int cp = Character.codePointAt(text, i);
                        HollowNative.nativeText(cp);
                        i += Character.charCount(cp);
                    }
                }
                return true;
            }

            @Override
            public boolean deleteSurroundingText(int beforeLength, int afterLength) {
                // IMEs send this for Backspace when there is no composing text.
                for (int i = 0; i < beforeLength; i++) {
                    HollowNative.nativeKey(1, 0x08, 0, 0, 0);
                    HollowNative.nativeKey(2, 0x08, 0, 0, 0);
                }
                return true;
            }

            @Override
            public boolean sendKeyEvent(KeyEvent event) {
                return handleKeyEvent(event, false) || super.sendKeyEvent(event);
            }
        };
    }

    void showKeyboard() {
        requestFocus();
        InputMethodManager imm = (InputMethodManager) getContext()
                .getSystemService(Context.INPUT_METHOD_SERVICE);
        if (imm != null) imm.showSoftInput(this, InputMethodManager.SHOW_IMPLICIT);
    }

    void hideKeyboard() {
        InputMethodManager imm = (InputMethodManager) getContext()
                .getSystemService(Context.INPUT_METHOD_SERVICE);
        if (imm != null) imm.hideSoftInputFromWindow(getWindowToken(), 0);
    }
}
