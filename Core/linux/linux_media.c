/* Core/linux/linux_media.c -- Linux audio/video playback through GStreamer 1.0.
   Included by linux.c, so alloc_command(), the active clip state and spx() are
   visible.

   Each player owns a playbin pipeline. Audio goes through the default
   autoaudiosink; for video a videoconvert -> appsink bin is installed as the
   playbin video-sink and the streaming thread copies decoded frames into a
   frame-locked buffer. The hollow_media_* control calls and bus polling run on
   the JS thread (hollow_poll_events / hollow_media_get_status); playback itself
   stays inside the GStreamer pipeline. No helper process or CLI tool is used. */

#if defined(HOLLOW_HAVE_GSTREAMER)
#include <gst/gst.h>
#include <gst/app/gstappsink.h>
#endif

#define HOLLOW_MEDIA_MAX 16
#define HOLLOW_MEDIA_ERROR_MAX 512
#define HOLLOW_MEDIA_MISSING_MAX 180

enum {
    HMEDIA_LOADING = 0,
    HMEDIA_PLAYING = 1,
    HMEDIA_PAUSED = 2,
    HMEDIA_STOPPED = 3,
    HMEDIA_ENDED = 4,
    HMEDIA_ERROR = 5
};

static const char *const MEDIA_GST_MISSING_ERROR =
    "Linux media playback requires GStreamer 1.0. Install the GStreamer runtime "
    "and plugins (Debian/Ubuntu: libgstreamer1.0-0 gstreamer1.0-plugins-base "
    "gstreamer1.0-plugins-good gstreamer1.0-libav; Fedora: gstreamer1 "
    "gstreamer1-plugins-base gstreamer1-plugins-good gstreamer1-libav), then "
    "restart the app.";

/* Shown when a codec or container element is missing at runtime. */
static const char *const MEDIA_GST_CODEC_HINT =
    "Install the GStreamer codec packages (Debian/Ubuntu: sudo apt install "
    "gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-plugins-ugly "
    "gstreamer1.0-libav; Fedora: gstreamer1-plugins-good "
    "gstreamer1-plugins-bad-free, plus gstreamer1-libav from RPM Fusion), then "
    "restart the app.";

#if defined(HOLLOW_HAVE_GSTREAMER)
typedef GMutex HollowMediaMutex;
static void media_mutex_init(HollowMediaMutex *lock) { g_mutex_init(lock); }
static void media_mutex_clear(HollowMediaMutex *lock) { g_mutex_clear(lock); }
static void media_mutex_lock(HollowMediaMutex *lock) { g_mutex_lock(lock); }
static void media_mutex_unlock(HollowMediaMutex *lock) { g_mutex_unlock(lock); }
#else
typedef int HollowMediaMutex;
static void media_mutex_init(HollowMediaMutex *lock) { *lock = 0; }
static void media_mutex_clear(HollowMediaMutex *lock) { (void)lock; }
static void media_mutex_lock(HollowMediaMutex *lock) { (void)lock; }
static void media_mutex_unlock(HollowMediaMutex *lock) { (void)lock; }
#endif

typedef struct HollowMedia {
    int kind; /* 0 audio, 1 video */
    char *src;
    HollowMediaMutex lock;
    HollowMediaMutex frame_lock;

    /* protected by lock */
    int want_playing;
    int loop;
    int muted;
    float volume;
    int state;
    double position;
    double duration;
    double start_time;
    int initial_seek_pending;
    int seek_settling;
    char missing[HOLLOW_MEDIA_MISSING_MAX]; /* missing-plugin names from the bus */
    char error[HOLLOW_MEDIA_ERROR_MAX];

    /* protected by frame_lock */
    unsigned char *frame;
    int frame_w;
    int frame_h;
    int video_width;
    int video_height;
    int has_frame;
    int suppress_preview;

#if defined(HOLLOW_HAVE_GSTREAMER)
    /* Only touched from the JS thread after create(); video frames arrive on
       GStreamer's streaming thread through the appsink callbacks. */
    GstElement *pipeline;
    GstElement *video_sink; /* raw pointer owned by the playbin video-sink bin */
    GstBus *bus;
#endif
} HollowMedia;

static HollowMedia *media_slots[HOLLOW_MEDIA_MAX];
static HollowMediaMutex media_slots_lock;
static int media_slots_ready = 0;

static void media_ensure_locks(void)
{
    if (media_slots_ready) return;
    media_mutex_init(&media_slots_lock);
    media_slots_ready = 1;
}

static const char *media_state_name(int state)
{
    switch (state) {
    case HMEDIA_LOADING: return "loading";
    case HMEDIA_PLAYING: return "playing";
    case HMEDIA_PAUSED: return "paused";
    case HMEDIA_STOPPED: return "stopped";
    case HMEDIA_ENDED: return "ended";
    case HMEDIA_ERROR: return "error";
    default: return "idle";
    }
}

static double media_clamp_time(double value, double duration)
{
    if (!(value >= 0.0)) return 0.0;
    if (duration > 0.0 && value > duration) return duration;
    return value;
}

static void media_set_error(HollowMedia *m, const char *message)
{
    media_mutex_lock(&m->lock);
    m->state = HMEDIA_ERROR;
    m->want_playing = 0;
    m->initial_seek_pending = 0;
    snprintf(m->error, sizeof(m->error), "%s",
             (message && *message) ? message : "Media playback failed.");
    media_mutex_unlock(&m->lock);
}

static void media_clear_frame(HollowMedia *m)
{
    media_mutex_lock(&m->frame_lock);
    m->suppress_preview = 1;
    free(m->frame);
    m->frame = NULL;
    m->frame_w = 0;
    m->frame_h = 0;
    m->has_frame = 0;
    media_mutex_unlock(&m->frame_lock);
}

static HollowMedia *media_lookup(int id)
{
    if (!media_slots_ready || id <= 0 || id > HOLLOW_MEDIA_MAX) return NULL;
    return media_slots[id - 1];
}

#if defined(HOLLOW_HAVE_GSTREAMER)

/* Mirrors GstPlayFlags (gstplay-enum.h is private to gst-plugins-base). */
#define HMEDIA_PLAY_FLAG_VIDEO       (1u << 0)
#define HMEDIA_PLAY_FLAG_AUDIO       (1u << 1)
#define HMEDIA_PLAY_FLAG_SOFT_VOLUME (1u << 4)

#if G_BYTE_ORDER == G_BIG_ENDIAN
#define HMEDIA_VIDEO_CAPS_FORMAT "RGBA"
#else
#define HMEDIA_VIDEO_CAPS_FORMAT "BGRA"
#endif

static int media_gst_ready(void)
{
    static int gst_state = 0; /* 0 = not tried, 1 = ready, -1 = unavailable */
    if (gst_state == 0) {
        GError *error = NULL;
        if (gst_init_check(NULL, NULL, &error)) {
            gst_state = 1;
        } else {
            if (error) g_error_free(error);
            gst_state = -1;
        }
    }
    return gst_state == 1;
}

/* Copies a decoded sample into the player's frame buffer. Called on the
   GStreamer streaming thread. */
static void media_store_sample(HollowMedia *m, GstSample *sample)
{
    if (!sample) return;
    GstCaps *caps = gst_sample_get_caps(sample);
    if (!caps) {
        gst_sample_unref(sample);
        return;
    }
    GstStructure *structure = gst_caps_get_structure(caps, 0);
    int width = 0, height = 0;
    if (!structure ||
        !gst_structure_get_int(structure, "width", &width) ||
        !gst_structure_get_int(structure, "height", &height) ||
        width <= 0 || height <= 0 ||
        width > 16384 || height > 16384) {
        gst_sample_unref(sample);
        return;
    }

    GstBuffer *buffer = gst_sample_get_buffer(sample);
    GstMapInfo map;
    if (!buffer || !gst_buffer_map(buffer, &map, GST_MAP_READ)) {
        gst_sample_unref(sample);
        return;
    }

    size_t row_bytes = (size_t)width * 4;
    size_t needed = row_bytes * (size_t)height;
    if (map.size >= needed) {
        size_t src_stride = row_bytes;
        if (map.size % (gsize)height == 0) {
            size_t candidate = (size_t)(map.size / (gsize)height);
            if (candidate >= row_bytes) src_stride = candidate;
        }
        if (src_stride * (size_t)(height - 1) + row_bytes > (size_t)map.size) {
            src_stride = row_bytes;
        }

        unsigned char *copy = (unsigned char *)malloc(needed);
        if (copy) {
            if (src_stride == row_bytes) {
                memcpy(copy, map.data, needed);
            } else {
                for (int y = 0; y < height; y++) {
                    memcpy(copy + (size_t)y * row_bytes,
                           map.data + (size_t)y * src_stride,
                           row_bytes);
                }
            }
            media_mutex_lock(&m->frame_lock);
            m->video_width = width;
            m->video_height = height;
            if (!m->suppress_preview) {
                free(m->frame);
                m->frame = copy;
                m->frame_w = width;
                m->frame_h = height;
                m->has_frame = 1;
                copy = NULL;
            }
            media_mutex_unlock(&m->frame_lock);
            free(copy);
        }
    }

    gst_buffer_unmap(buffer, &map);
    gst_sample_unref(sample);
}

static GstFlowReturn media_on_new_preroll(GstAppSink *sink, gpointer user_data)
{
    HollowMedia *m = (HollowMedia *)user_data;
    GstSample *sample = gst_app_sink_pull_preroll(sink);
    if (sample) media_store_sample(m, sample);
    return GST_FLOW_OK;
}

static GstFlowReturn media_on_new_sample(GstAppSink *sink, gpointer user_data)
{
    HollowMedia *m = (HollowMedia *)user_data;
    GstSample *sample = gst_app_sink_pull_sample(sink);
    if (sample) media_store_sample(m, sample);
    return GST_FLOW_OK;
}

static int media_setup_video_sink(HollowMedia *m, GstElement *pipeline)
{
    GstElement *bin = gst_bin_new("hollow-video-bin");
    GstElement *convert = gst_element_factory_make("videoconvert", NULL);
    GstElement *sink = gst_element_factory_make("appsink", NULL);
    if (!bin || !convert || !sink) {
        if (convert) gst_object_unref(gst_object_ref_sink(convert));
        if (sink) gst_object_unref(gst_object_ref_sink(sink));
        if (bin) gst_object_unref(gst_object_ref_sink(bin));
        media_set_error(m,
            "GStreamer video output is unavailable. Install the GStreamer base "
            "plugins (gstreamer1.0-plugins-base on Debian/Ubuntu, "
            "gstreamer1-plugins-base on Fedora), which provide videoconvert and "
            "appsink.");
        return 0;
    }

    gst_object_ref_sink(bin);
    int added_convert = gst_bin_add(GST_BIN(bin), convert);
    int added_sink = added_convert && gst_bin_add(GST_BIN(bin), sink);
    if (!added_convert || !added_sink) {
        if (!added_convert) gst_object_unref(gst_object_ref_sink(convert));
        if (!added_sink) gst_object_unref(gst_object_ref_sink(sink));
        gst_object_unref(bin);
        media_set_error(m, "Unable to build the GStreamer video output.");
        return 0;
    }
    if (!gst_element_link(convert, sink)) {
        gst_object_unref(bin);
        media_set_error(m, "Unable to link the GStreamer video output.");
        return 0;
    }

    GstCaps *caps = gst_caps_new_simple(
        "video/x-raw", "format", G_TYPE_STRING, HMEDIA_VIDEO_CAPS_FORMAT, NULL);
    if (!caps) {
        gst_object_unref(bin);
        media_set_error(m, "Unable to configure the GStreamer video output.");
        return 0;
    }
    gst_app_sink_set_caps(GST_APP_SINK(sink), caps);
    gst_caps_unref(caps);
    g_object_set(G_OBJECT(sink),
                 "emit-signals", FALSE,
                 "sync", TRUE,
                 "max-buffers", 2u,
                 "drop", TRUE,
                 NULL);

    GstAppSinkCallbacks callbacks;
    memset(&callbacks, 0, sizeof(callbacks));
    callbacks.new_preroll = media_on_new_preroll;
    callbacks.new_sample = media_on_new_sample;
    gst_app_sink_set_callbacks(GST_APP_SINK(sink), &callbacks, m, NULL);

    GstPad *convert_pad = gst_element_get_static_pad(convert, "sink");
    if (!convert_pad) {
        gst_object_unref(bin);
        media_set_error(m, "Unable to build the GStreamer video output.");
        return 0;
    }
    GstPad *ghost_pad = gst_ghost_pad_new("sink", convert_pad);
    gst_object_unref(convert_pad);
    if (!ghost_pad || !gst_element_add_pad(bin, ghost_pad)) {
        if (ghost_pad) gst_object_unref(gst_object_ref_sink(ghost_pad));
        gst_object_unref(bin);
        media_set_error(m, "Unable to build the GStreamer video output.");
        return 0;
    }

    /* playbin's playsink takes its own reference to the bin. */
    m->video_sink = sink;
    g_object_set(G_OBJECT(pipeline), "video-sink", bin, NULL);
    gst_object_unref(bin);
    return 1;
}

static int media_query_duration(GstElement *pipeline, double *out_seconds)
{
    gint64 duration = 0;
    if (!pipeline) return 0;
    if (!gst_element_query_duration(pipeline, GST_FORMAT_TIME, &duration)) return 0;
    if (duration <= 0) return 0;
    *out_seconds = (double)duration / (double)GST_SECOND;
    return 1;
}

static int media_query_position(GstElement *pipeline, double *out_seconds)
{
    gint64 position = 0;
    if (!pipeline) return 0;
    if (!gst_element_query_position(pipeline, GST_FORMAT_TIME, &position)) return 0;
    if (position < 0) return 0;
    *out_seconds = (double)position / (double)GST_SECOND;
    return 1;
}

static gboolean media_seek_to(HollowMedia *m, double seconds)
{
    if (!m->pipeline) return FALSE;
    if (!(seconds >= 0.0)) seconds = 0.0;
    gint64 target = (gint64)(seconds * (double)GST_SECOND);
    if (target < 0) target = 0;
    return gst_element_seek_simple(m->pipeline, GST_FORMAT_TIME,
        GST_SEEK_FLAG_FLUSH | GST_SEEK_FLAG_ACCURATE, target);
}

/* Handles GST_MESSAGE_ASYNC_DONE for loading, initial start-time seeks and
   seeks issued while paused/stopped/ended. */
static void media_handle_async_done(HollowMedia *m)
{
    int do_initial_seek = 0;
    double seek_target = 0.0;

    media_mutex_lock(&m->lock);
    if (m->state == HMEDIA_ERROR) {
        media_mutex_unlock(&m->lock);
        return;
    }
    m->seek_settling = 0;
    if (m->initial_seek_pending) {
        m->initial_seek_pending = 0;
        if (m->start_time > 0.0) {
            do_initial_seek = 1;
            seek_target = m->start_time;
            m->position = seek_target;
        } else if (m->state == HMEDIA_LOADING) {
            m->state = m->want_playing ? HMEDIA_PLAYING : HMEDIA_PAUSED;
        }
    } else if (m->state == HMEDIA_LOADING) {
        m->state = m->want_playing ? HMEDIA_PLAYING : HMEDIA_PAUSED;
    }
    int state_after = m->state;
    media_mutex_unlock(&m->lock);

    double duration = 0.0;
    int have_duration = media_query_duration(m->pipeline, &duration);
    double position = 0.0;
    int have_position = 0;
    if (!do_initial_seek && state_after != HMEDIA_STOPPED && state_after != HMEDIA_ENDED) {
        have_position = media_query_position(m->pipeline, &position);
    }

    media_mutex_lock(&m->lock);
    if (m->state != HMEDIA_ERROR) {
        if (have_duration && duration > 0.0) m->duration = duration;
        if (have_position && m->state != HMEDIA_STOPPED && m->state != HMEDIA_ENDED) {
            m->position = media_clamp_time(position, m->duration);
        }
    }
    media_mutex_unlock(&m->lock);

    if (do_initial_seek) {
        if (!media_seek_to(m, seek_target)) {
            media_set_error(m, "Unable to seek to the media start position.");
        }
    }
}

static void media_handle_eos(HollowMedia *m)
{
    int loop = 0;
    media_mutex_lock(&m->lock);
    if (m->state == HMEDIA_ERROR) {
        media_mutex_unlock(&m->lock);
        return;
    }
    loop = m->loop;
    if (!loop) {
        m->state = HMEDIA_ENDED;
        m->want_playing = 0;
        m->seek_settling = 0;
        if (m->duration > 0.0) m->position = m->duration;
        media_mutex_unlock(&m->lock);
        if (m->pipeline) gst_element_set_state(m->pipeline, GST_STATE_PAUSED);
        return;
    }
    m->position = 0.0;
    m->seek_settling = 1;
    media_mutex_unlock(&m->lock);

    if (!m->pipeline) return;
    if (media_seek_to(m, 0.0)) {
        if (gst_element_set_state(m->pipeline, GST_STATE_PLAYING) != GST_STATE_CHANGE_FAILURE) {
            media_mutex_lock(&m->lock);
            if (m->state != HMEDIA_ERROR) {
                m->state = HMEDIA_PLAYING;
                m->want_playing = 1;
            }
            media_mutex_unlock(&m->lock);
        } else {
            media_set_error(m, "Unable to restart looping media.");
        }
    } else {
        media_set_error(m, "Unable to restart looping media.");
    }
}

/* Records a missing-plugin element message (posted by decodebin/uridecodebin
   before the matching error) so the error can name the missing decoder or
   element instead of only showing GStreamer's generic message. */
static void media_record_missing(HollowMedia *m, const GstStructure *st)
{
    if (!m || !st) return;
    if (!gst_structure_has_name(st, "missing-plugin") &&
        !gst_structure_has_name(st, "missing-element")) return;
    const gchar *name = gst_structure_get_string(st, "name");
    const gchar *type = gst_structure_get_string(st, "type");
    char entry[96];
    if (name && *name) {
        snprintf(entry, sizeof(entry), "%s", name);
    } else if (type && *type) {
        snprintf(entry, sizeof(entry), "%s plug-in", type);
    } else {
        return;
    }
    size_t entry_len = strlen(entry);
    media_mutex_lock(&m->lock);
    if (m->state != HMEDIA_ERROR) {
        size_t used = strlen(m->missing);
        if (used == 0) {
            if (entry_len < sizeof(m->missing)) {
                memcpy(m->missing, entry, entry_len + 1);
            }
        } else if (!strstr(m->missing, entry) &&
                   used + 2 + entry_len < sizeof(m->missing)) {
            m->missing[used++] = ',';
            m->missing[used++] = ' ';
            memcpy(m->missing + used, entry, entry_len + 1);
        }
    }
    media_mutex_unlock(&m->lock);
}

static void media_poll_bus(HollowMedia *m)
{
    if (!m || !m->bus) return;

    GstMessage *msg;
    while ((msg = gst_bus_pop_filtered(m->bus,
                GST_MESSAGE_ASYNC_DONE | GST_MESSAGE_ERROR |
                GST_MESSAGE_EOS | GST_MESSAGE_DURATION_CHANGED |
                GST_MESSAGE_ELEMENT)) != NULL) {
        switch (GST_MESSAGE_TYPE(msg)) {
        case GST_MESSAGE_ERROR: {
            GError *err = NULL;
            gchar *debug = NULL;
            gst_message_parse_error(msg, &err, &debug);
            int missing_plugin = err && err->domain == GST_CORE_ERROR &&
                                 err->code == GST_CORE_ERROR_MISSING_PLUGIN;
            if (!missing_plugin && err && err->message &&
                strstr(err->message, "missing a plug-in")) {
                missing_plugin = 1;
            }
            char message[HOLLOW_MEDIA_ERROR_MAX];
            if (missing_plugin) {
                char missing[HOLLOW_MEDIA_MISSING_MAX];
                media_mutex_lock(&m->lock);
                memcpy(missing, m->missing, sizeof(missing));
                missing[HOLLOW_MEDIA_MISSING_MAX - 1] = '\0';
                media_mutex_unlock(&m->lock);
                if (missing[0]) {
                    snprintf(message, sizeof(message),
                             "Missing GStreamer plug-in: %s. %s",
                             missing, MEDIA_GST_CODEC_HINT);
                } else {
                    snprintf(message, sizeof(message),
                             "Your GStreamer installation is missing a plug-in for "
                             "this media. %s", MEDIA_GST_CODEC_HINT);
                }
            } else if (err && err->message && *err->message) {
                snprintf(message, sizeof(message), "%s", err->message);
            } else {
                snprintf(message, sizeof(message), "Media playback failed.");
            }
            if (err) g_error_free(err);
            g_free(debug);
            int was_error;
            media_mutex_lock(&m->lock);
            was_error = m->state == HMEDIA_ERROR;
            media_mutex_unlock(&m->lock);
            if (!was_error) {
                media_set_error(m, message);
                if (m->pipeline) gst_element_set_state(m->pipeline, GST_STATE_READY);
            }
            break;
        }
        case GST_MESSAGE_ASYNC_DONE:
            media_handle_async_done(m);
            break;
        case GST_MESSAGE_EOS:
            media_handle_eos(m);
            break;
        case GST_MESSAGE_DURATION_CHANGED: {
            double duration = 0.0;
            if (media_query_duration(m->pipeline, &duration)) {
                media_mutex_lock(&m->lock);
                if (m->state != HMEDIA_ERROR && m->state != HMEDIA_LOADING) {
                    m->duration = duration;
                    m->position = media_clamp_time(m->position, duration);
                }
                media_mutex_unlock(&m->lock);
            }
            break;
        }
        case GST_MESSAGE_ELEMENT:
            media_record_missing(m, gst_message_get_structure(msg));
            break;
        default:
            break;
        }
        gst_message_unref(msg);
    }
}

/* Refreshes the cached duration and position while playing or paused. */
static void media_refresh_progress(HollowMedia *m)
{
    if (!m || !m->pipeline) return;
    int state, settling;
    media_mutex_lock(&m->lock);
    state = m->state;
    settling = m->seek_settling;
    media_mutex_unlock(&m->lock);
    if (state == HMEDIA_ERROR || state == HMEDIA_STOPPED || state == HMEDIA_ENDED) return;

    double duration = 0.0;
    int have_duration = media_query_duration(m->pipeline, &duration);
    double position = 0.0;
    int have_position = 0;
    if (!settling && (state == HMEDIA_PLAYING || state == HMEDIA_PAUSED)) {
        have_position = media_query_position(m->pipeline, &position);
    }

    media_mutex_lock(&m->lock);
    if (m->state != HMEDIA_ERROR && m->state != HMEDIA_STOPPED && m->state != HMEDIA_ENDED) {
        if (have_duration && duration > 0.0) m->duration = duration;
        if (have_position && !m->seek_settling &&
            (m->state == HMEDIA_PLAYING || m->state == HMEDIA_PAUSED)) {
            m->position = media_clamp_time(position, m->duration);
        }
    }
    media_mutex_unlock(&m->lock);
}

static void media_build_pipeline(HollowMedia *m)
{
    if (!media_gst_ready()) {
        media_set_error(m, MEDIA_GST_MISSING_ERROR);
        return;
    }
    media_mutex_lock(&m->lock);
    m->missing[0] = '\0';
    media_mutex_unlock(&m->lock);

    gchar *uri = NULL;
    if (gst_uri_is_valid(m->src)) {
        uri = g_strdup(m->src);
    } else {
        GError *uri_error = NULL;
        uri = g_filename_to_uri(m->src, NULL, &uri_error);
        if (!uri) {
            if (uri_error) g_error_free(uri_error);
            gchar *absolute = g_canonicalize_filename(m->src, NULL);
            uri = g_filename_to_uri(absolute, NULL, NULL);
            g_free(absolute);
        }
    }
    if (!uri) {
        media_set_error(m, "Unable to open the media source.");
        return;
    }

    GstElement *pipeline = gst_element_factory_make("playbin", NULL);
    if (!pipeline) {
        g_free(uri);
        media_set_error(m,
            "GStreamer playbin is unavailable. Install the GStreamer base "
            "plugins (gstreamer1.0-plugins-base on Debian/Ubuntu, "
            "gstreamer1-plugins-base on Fedora).");
        return;
    }
    gst_object_ref_sink(pipeline);

    guint flags = HMEDIA_PLAY_FLAG_AUDIO | HMEDIA_PLAY_FLAG_SOFT_VOLUME;
    if (m->kind == 1) flags |= HMEDIA_PLAY_FLAG_VIDEO;
    g_object_set(G_OBJECT(pipeline),
                 "uri", uri,
                 "flags", flags,
                 "volume", (gdouble)m->volume,
                 "mute", m->muted ? TRUE : FALSE,
                 NULL);
    g_free(uri);

    if (m->kind == 1 && !media_setup_video_sink(m, pipeline)) {
        gst_object_unref(pipeline);
        return;
    }

    GstBus *bus = gst_element_get_bus(pipeline);
    if (!bus) {
        gst_object_unref(pipeline);
        media_set_error(m, "Unable to create the GStreamer message bus.");
        return;
    }

    m->pipeline = pipeline;
    m->bus = bus;

    GstState target = m->want_playing ? GST_STATE_PLAYING : GST_STATE_PAUSED;
    if (gst_element_set_state(pipeline, target) == GST_STATE_CHANGE_FAILURE) {
        media_set_error(m, "Unable to start media playback.");
        gst_element_set_state(pipeline, GST_STATE_READY);
    }
}

#else /* !HOLLOW_HAVE_GSTREAMER */

static void media_poll_bus(HollowMedia *m) { (void)m; }
static void media_refresh_progress(HollowMedia *m) { (void)m; }

static void media_build_pipeline(HollowMedia *m)
{
    media_set_error(m, MEDIA_GST_MISSING_ERROR);
}

#endif /* HOLLOW_HAVE_GSTREAMER */

/* ---------------------------------------------------------
   Public native media API
--------------------------------------------------------- */

HOLLOW_EXPORT int hollow_media_create(
    int kind, const char *src, int auto_play, int loop, int muted, float volume, float start_time)
{
    if (!src || !*src) return 0;
    media_ensure_locks();

    media_mutex_lock(&media_slots_lock);
    int slot = -1;
    for (int i = 0; i < HOLLOW_MEDIA_MAX; i++) {
        if (!media_slots[i]) { slot = i; break; }
    }
    if (slot < 0) {
        media_mutex_unlock(&media_slots_lock);
        return 0;
    }
    HollowMedia *m = (HollowMedia *)calloc(1, sizeof(HollowMedia));
    if (!m) {
        media_mutex_unlock(&media_slots_lock);
        return 0;
    }
    size_t src_len = strlen(src);
    m->src = (char *)malloc(src_len + 1);
    if (!m->src) {
        free(m);
        media_mutex_unlock(&media_slots_lock);
        return 0;
    }
    memcpy(m->src, src, src_len + 1);

    m->kind = kind == 1 ? 1 : 0;
    media_mutex_init(&m->lock);
    media_mutex_init(&m->frame_lock);
    m->state = HMEDIA_LOADING;
    m->want_playing = auto_play ? 1 : 0;
    m->loop = loop ? 1 : 0;
    m->muted = muted ? 1 : 0;
    if (!(volume >= 0.0f)) volume = 0.0f;
    if (volume > 1.0f) volume = 1.0f;
    m->volume = volume;
    if (!(start_time >= 0.0f)) start_time = 0.0f;
    m->start_time = (double)start_time;
    m->position = (double)start_time;
    m->initial_seek_pending = 1;
    m->suppress_preview = 0;

    media_slots[slot] = m;
    int id = slot + 1;
    media_mutex_unlock(&media_slots_lock);

    media_build_pipeline(m);
    return id;
}

HOLLOW_EXPORT void hollow_media_destroy(int id)
{
    if (!media_slots_ready) return;
    media_mutex_lock(&media_slots_lock);
    HollowMedia *m = (id > 0 && id <= HOLLOW_MEDIA_MAX) ? media_slots[id - 1] : NULL;
    if (m) media_slots[id - 1] = NULL;
    media_mutex_unlock(&media_slots_lock);
    if (!m) return;

#if defined(HOLLOW_HAVE_GSTREAMER)
    if (m->pipeline) {
        /* Stop the streaming thread before freeing anything it can touch. */
        if (m->video_sink) m->video_sink = NULL;
        gst_element_set_state(m->pipeline, GST_STATE_NULL);
    }
    if (m->bus) {
        gst_object_unref(m->bus);
        m->bus = NULL;
    }
    if (m->pipeline) {
        gst_object_unref(m->pipeline);
        m->pipeline = NULL;
    }
#endif

    media_mutex_clear(&m->frame_lock);
    media_mutex_clear(&m->lock);
    free(m->frame);
    free(m->src);
    free(m);
}

HOLLOW_EXPORT void hollow_media_play(int id)
{
    HollowMedia *m = media_lookup(id);
    if (!m) return;

    int state;
    int restart_from_start = 0;
    int set_playing = 0;
    media_mutex_lock(&m->lock);
    state = m->state;
    if (state != HMEDIA_ERROR) {
        if (state == HMEDIA_ENDED) {
            m->want_playing = 1;
            m->state = HMEDIA_LOADING;
            m->position = 0.0;
            m->seek_settling = 1;
            restart_from_start = 1;
            set_playing = 1;
        } else if (state == HMEDIA_PAUSED) {
            m->want_playing = 1;
            m->state = HMEDIA_PLAYING;
            set_playing = 1;
        } else if (state == HMEDIA_STOPPED) {
            m->want_playing = 1;
            m->state = HMEDIA_PLAYING;
            m->position = 0.0;
            m->seek_settling = 1;
            restart_from_start = 1;
            set_playing = 1;
        } else if (state == HMEDIA_LOADING) {
            m->want_playing = 1;
        } else if (state == HMEDIA_PLAYING) {
            m->want_playing = 1;
        }
    }
    media_mutex_unlock(&m->lock);

    if (state == HMEDIA_ERROR) return;
    if (set_playing) {
        media_mutex_lock(&m->frame_lock);
        m->suppress_preview = 0;
        media_mutex_unlock(&m->frame_lock);
    }
    (void)restart_from_start;

#if defined(HOLLOW_HAVE_GSTREAMER)
    if (!m->pipeline) return;
    if (restart_from_start) {
        if (!media_seek_to(m, 0.0)) {
            media_set_error(m, "Unable to restart media playback.");
            return;
        }
    }
    if (set_playing || state == HMEDIA_LOADING) {
        GstStateChangeReturn ret = gst_element_set_state(m->pipeline, GST_STATE_PLAYING);
        if (ret == GST_STATE_CHANGE_FAILURE) {
            media_set_error(m, "Unable to start media playback.");
        }
    }
#endif
}

HOLLOW_EXPORT void hollow_media_pause(int id)
{
    HollowMedia *m = media_lookup(id);
    if (!m) return;

    int state;
    int pause_pipeline = 0;
    media_mutex_lock(&m->lock);
    state = m->state;
    if (state != HMEDIA_ERROR) {
        m->want_playing = 0;
        if (state == HMEDIA_PLAYING) {
            m->state = HMEDIA_PAUSED;
            pause_pipeline = 1;
        } else if (state == HMEDIA_LOADING) {
            pause_pipeline = 1;
        }
    }
    media_mutex_unlock(&m->lock);

    if (state == HMEDIA_ERROR) return;
    (void)pause_pipeline;
#if defined(HOLLOW_HAVE_GSTREAMER)
    if (!m->pipeline) return;
    if (state == HMEDIA_PLAYING) media_refresh_progress(m);
    if (pause_pipeline) {
        if (gst_element_set_state(m->pipeline, GST_STATE_PAUSED) == GST_STATE_CHANGE_FAILURE) {
            media_set_error(m, "Unable to pause media playback.");
        }
    }
#endif
}

HOLLOW_EXPORT void hollow_media_stop(int id)
{
    HollowMedia *m = media_lookup(id);
    if (!m) return;

    int state;
    media_mutex_lock(&m->lock);
    state = m->state;
    if (state != HMEDIA_ERROR) {
        m->want_playing = 0;
        m->initial_seek_pending = 0;
        m->seek_settling = 0;
        m->state = HMEDIA_STOPPED;
        m->position = 0.0;
    }
    media_mutex_unlock(&m->lock);

    if (state == HMEDIA_ERROR) return;
    media_clear_frame(m);

#if defined(HOLLOW_HAVE_GSTREAMER)
    if (!m->pipeline) return;
    if (gst_element_set_state(m->pipeline, GST_STATE_PAUSED) == GST_STATE_CHANGE_FAILURE) {
        media_set_error(m, "Unable to stop media playback.");
        return;
    }
    if (state != HMEDIA_LOADING && state != HMEDIA_STOPPED) {
        if (!media_seek_to(m, 0.0)) {
            media_set_error(m, "Unable to stop media playback.");
        }
    }
#endif
}

HOLLOW_EXPORT void hollow_media_seek(int id, float seconds)
{
    HollowMedia *m = media_lookup(id);
    if (!m) return;

    int state;
    double target;
    int moved_to_paused_or_playing = 0;
    media_mutex_lock(&m->lock);
    state = m->state;
    target = seconds;
    if (!(target >= 0.0)) target = 0.0;
    if (state != HMEDIA_ERROR && state != HMEDIA_LOADING) {
        target = media_clamp_time(target, m->duration);
        m->position = target;
        m->seek_settling = 1;
        if (state == HMEDIA_STOPPED || state == HMEDIA_ENDED) {
            m->state = m->want_playing ? HMEDIA_PLAYING : HMEDIA_PAUSED;
            moved_to_paused_or_playing = 1;
        }
    }
    media_mutex_unlock(&m->lock);

    if (state == HMEDIA_ERROR || state == HMEDIA_LOADING) return;
    media_mutex_lock(&m->frame_lock);
    m->suppress_preview = 0;
    media_mutex_unlock(&m->frame_lock);

#if defined(HOLLOW_HAVE_GSTREAMER)
    if (!m->pipeline) return;
    if (moved_to_paused_or_playing && state == HMEDIA_ENDED) {
        /* The pipeline was paused at EOS; seeking flushes it back to a
           prerolled frame even though playbin keeps its requested state. */
        gst_element_set_state(m->pipeline, m->want_playing ? GST_STATE_PLAYING : GST_STATE_PAUSED);
    }
    if (!media_seek_to(m, target)) {
        media_set_error(m, "Unable to seek media playback.");
    }
#else
    (void)moved_to_paused_or_playing;
#endif
}

HOLLOW_EXPORT void hollow_media_set_volume(int id, float volume)
{
    HollowMedia *m = media_lookup(id);
    if (!m) return;
    if (!(volume >= 0.0f)) volume = 0.0f;
    if (volume > 1.0f) volume = 1.0f;
    media_mutex_lock(&m->lock);
    m->volume = volume;
    media_mutex_unlock(&m->lock);
#if defined(HOLLOW_HAVE_GSTREAMER)
    if (m->pipeline) g_object_set(G_OBJECT(m->pipeline), "volume", (gdouble)volume, NULL);
#endif
}

HOLLOW_EXPORT void hollow_media_set_muted(int id, int muted)
{
    HollowMedia *m = media_lookup(id);
    if (!m) return;
    int value = muted ? 1 : 0;
    media_mutex_lock(&m->lock);
    m->muted = value;
    media_mutex_unlock(&m->lock);
#if defined(HOLLOW_HAVE_GSTREAMER)
    if (m->pipeline) g_object_set(G_OBJECT(m->pipeline), "mute", value ? TRUE : FALSE, NULL);
#endif
}

HOLLOW_EXPORT void hollow_media_set_loop(int id, int loop)
{
    HollowMedia *m = media_lookup(id);
    if (!m) return;
    media_mutex_lock(&m->lock);
    m->loop = loop ? 1 : 0;
    media_mutex_unlock(&m->lock);
}

static void media_json_escape(char *out, size_t cap, const char *text)
{
    size_t used = 0;
    if (cap == 0) return;
    out[used++] = '"';
    if (text) {
        for (const unsigned char *p = (const unsigned char *)text; *p && used + 7 < cap; p++) {
            unsigned char ch = *p;
            if (ch == '"' || ch == '\\') {
                out[used++] = '\\';
                out[used++] = (char)ch;
            } else if (ch == '\n') {
                out[used++] = '\\'; out[used++] = 'n';
            } else if (ch == '\r') {
                out[used++] = '\\'; out[used++] = 'r';
            } else if (ch == '\t') {
                out[used++] = '\\'; out[used++] = 't';
            } else if (ch < 0x20) {
                used += (size_t)snprintf(out + used, cap - used, "\\u%04x", (unsigned)ch);
            } else {
                out[used++] = (char)ch;
            }
        }
    }
    if (used + 1 < cap) out[used++] = '"';
    out[used] = '\0';
}

HOLLOW_EXPORT int hollow_media_get_status(int id, char *buffer, int capacity)
{
    if (!buffer || capacity < 64) return 0;
    buffer[0] = '\0';
    if (!media_slots_ready) return 0;

    HollowMedia *m = media_lookup(id);
    if (!m) return 0;

    media_poll_bus(m);
    media_refresh_progress(m);

    int state;
    double position, duration;
    float volume;
    int muted, loop, width, height, has_frame;
    char error[HOLLOW_MEDIA_ERROR_MAX];

    media_mutex_lock(&m->lock);
    state = m->state;
    position = m->position;
    duration = m->duration;
    volume = m->volume;
    muted = m->muted;
    loop = m->loop;
    memcpy(error, m->error, sizeof(error));
    error[HOLLOW_MEDIA_ERROR_MAX - 1] = '\0';
    media_mutex_unlock(&m->lock);

    media_mutex_lock(&m->frame_lock);
    width = m->video_width;
    height = m->video_height;
    has_frame = m->has_frame;
    media_mutex_unlock(&m->frame_lock);

    char escaped[HOLLOW_MEDIA_ERROR_MAX * 2];
    escaped[0] = '\0';
    if (error[0]) media_json_escape(escaped, sizeof(escaped), error);
    snprintf(buffer, (size_t)capacity,
        "{\"state\":\"%s\",\"position\":%.4f,\"duration\":%.4f,"
        "\"volume\":%.4f,\"muted\":%s,\"loop\":%s,"
        "\"videoWidth\":%d,\"videoHeight\":%d,\"frame\":%s%s%s}",
        media_state_name(state), position, duration, (double)volume,
        muted ? "true" : "false", loop ? "true" : "false",
        width, height, (has_frame && width > 0) ? "true" : "false",
        escaped[0] ? ",\"error\":" : "", escaped[0] ? escaped : "");
    return 1;
}

/* Queues a video surface. The renderer recognises src_w = -id and replays the
   latest decoded frame during every frame. Clip state is captured so rounded
   or rectangular container clipping still applies to the video surface. */
HOLLOW_EXPORT void hollow_media_draw(int id, int x, int y, int w, int h)
{
    if (id <= 0 || w <= 0 || h <= 0) return;
    HollowCommand *c = alloc_command();
    if (!c) return;
    c->type = HOLLOW_CMD_IMAGE;
    c->x = x;
    c->y = y;
    c->width = w;
    c->height = h;
    c->src_w = -id;
    c->src_h = 0;
    c->clip_x = clip_x; c->clip_y = clip_y; c->clip_w = clip_w; c->clip_h = clip_h;
    c->clip_radius = clip_radius;
}

/* Draws the newest decoded frame with Cairo at device-pixel coordinates. */
static void hollow_media_render_frame(cairo_t *c, int id, int x, int y, int w, int h)
{
    if (!c || !media_slots_ready || id <= 0 || w <= 0 || h <= 0) return;
    HollowMedia *m = media_lookup(id);
    if (!m || m->kind != 1) return;

    media_mutex_lock(&m->frame_lock);
    if (m->frame && m->frame_w > 0 && m->frame_h > 0) {
        cairo_surface_t *frame = cairo_image_surface_create_for_data(
            m->frame, CAIRO_FORMAT_ARGB32, m->frame_w, m->frame_h, m->frame_w * 4);
        if (cairo_surface_status(frame) == CAIRO_STATUS_SUCCESS) {
            cairo_save(c);
            cairo_rectangle(c, x, y, w, h);
            cairo_clip(c);
            cairo_translate(c, x, y);
            cairo_scale(c, (double)w / (double)m->frame_w, (double)h / (double)m->frame_h);
            cairo_set_source_surface(c, frame, 0, 0);
            cairo_paint(c);
            cairo_restore(c);
        }
        cairo_surface_destroy(frame);
    }
    media_mutex_unlock(&m->frame_lock);
}

/* Called from hollow_poll_events: advance bus-driven state (errors, end of
   stream, looping) for every live player before the window is repainted. */
static void hollow_linux_media_tick(void)
{
    if (!media_slots_ready) return;
    for (int i = 0; i < HOLLOW_MEDIA_MAX; i++) {
        HollowMedia *m = media_slots[i];
        if (m) media_poll_bus(m);
    }
}
