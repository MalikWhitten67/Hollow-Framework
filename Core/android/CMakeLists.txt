cmake_minimum_required(VERSION 3.22.1)
project(hollow_android C)

set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

set(HOLLOW_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/../..")
set(QUICKJS_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../quickjs")
set(QUICKJS_VENDOR "${QUICKJS_DIR}/vendor")

# Vendored QuickJS 2025-09-13. Compiled as plain C; only the five library
# sources are needed (qjs, qjsc, quickjs-libc and repl are not used).
add_library(hollow_quickjs STATIC
    "${QUICKJS_VENDOR}/quickjs.c"
    "${QUICKJS_VENDOR}/cutils.c"
    "${QUICKJS_VENDOR}/dtoa.c"
    "${QUICKJS_VENDOR}/libregexp.c"
    "${QUICKJS_VENDOR}/libunicode.c"
)
target_include_directories(hollow_quickjs PUBLIC "${QUICKJS_VENDOR}")
target_compile_definitions(hollow_quickjs PRIVATE
    _GNU_SOURCE
    CONFIG_VERSION="2025-09-13"
)
target_compile_options(hollow_quickjs PRIVATE
    -Wno-unused-function
    -Wno-unused-variable
    -Wno-sign-compare
    -Wno-deprecated-declarations
)

# JNI adapter + embedded QuickJS host (platform-neutral) + Android backend.
# android.c textually includes Core/common/hollow_core.c and hollow_css.c, the
# same single-translation-unit pattern used by the Windows and Linux backends.
add_library(hollow SHARED
    "${CMAKE_CURRENT_SOURCE_DIR}/android.c"
    "${CMAKE_CURRENT_SOURCE_DIR}/android_jni.c"
    "${QUICKJS_DIR}/hollow_quickjs.c"
)

target_include_directories(hollow PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}"
    "${HOLLOW_ROOT}/Core"
    "${QUICKJS_DIR}"
    "${QUICKJS_VENDOR}"
)
target_compile_definitions(hollow PRIVATE _GNU_SOURCE)
target_compile_options(hollow PRIVATE
    -Wall
    -Wextra
    -Wno-unused-parameter
    -Wno-unused-function
    -Wno-missing-field-initializers
)

# QuickJS needs libm; Android logging uses liblog; ANativeWindow_* (lock,
# unlockAndPost, setBuffersGeometry, acquire, release and ANativeWindow_fromSurface
# from native_window_jni.h) are exported by libandroid.
find_library(LOG_LIB log)
find_library(ANDROID_LIB android)
if(NOT ANDROID_LIB)
    message(FATAL_ERROR "libandroid not found in the NDK sysroot (needed for ANativeWindow_* symbols)")
endif()
target_link_libraries(hollow PRIVATE hollow_quickjs ${LOG_LIB} ${ANDROID_LIB} m)

# The JVM loads libhollow.so via System.loadLibrary("hollow").
set_target_properties(hollow PROPERTIES
    LIBRARY_OUTPUT_DIRECTORY "${CMAKE_LIBRARY_OUTPUT_DIRECTORY}"
)
