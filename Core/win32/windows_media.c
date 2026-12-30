/* Core/win32/windows_media.c -- Windows Media Foundation media player.
   Included by windows.c, so window_handle, spx() and UTF-8 helpers are visible.

   Each player owns a worker thread. The worker reads samples with an
   IMFSourceReader (PCM audio to waveOut, RGB32 video frames for hollow_media_draw)
   and the public hollow_media_* functions only post commands and read a status
   snapshot. Audio is streamed; video playback is silent on this backend for now. */

#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <mmsystem.h>
#include <process.h>

#define HOLLOW_MEDIA_MAX 16
#define HOLLOW_MEDIA_ERROR_MAX 512

enum {
    HMEDIA_LOADING = 0,
    HMEDIA_PLAYING = 1,
    HMEDIA_PAUSED = 2,
    HMEDIA_STOPPED = 3,
    HMEDIA_ENDED = 4,
    HMEDIA_ERROR = 5
};

typedef struct HollowWaveBuf {
    WAVEHDR *hdr;
    struct HollowWaveBuf *next;
} HollowWaveBuf;

typedef struct HollowMedia {
    int kind; /* 0 audio, 1 video */
    char *src;
    CRITICAL_SECTION lock;
    CRITICAL_SECTION frame_lock;

    /* protected by lock */
    int stop_pending;
    int seek_pending;
    double seek_time;
    int want_playing;
    int loop;
    int muted;
    float volume;
    int state;
    double position;
    double duration;
    int width;
    int height;
    int has_frame;
    int shutdown;
    char error[HOLLOW_MEDIA_ERROR_MAX];

    /* worker-only */
    HANDLE thread;
    HANDLE wake_event;
    IMFSourceReader *reader;
    int wave_open;
    HWAVEOUT wave;
    WAVEFORMATEX wfx;
    int audio_eof;
    int audio_pending;
    HollowWaveBuf *audio_buffers;
    double base_pos;
    ULONGLONG clock_start;
    int applied_muted;
    float applied_volume;
    int preview_pending;
    IMFSample *pending_frame;
    double pending_frame_ts;
    int eof_after_pending;
    int video_eof;

    /* protected by frame_lock */
    unsigned char *frame_rgb;
    int frame_w;
    int frame_h;
} HollowMedia;

static HollowMedia *media_slots[HOLLOW_MEDIA_MAX];
static CRITICAL_SECTION media_slots_lock;
static int media_slots_lock_ready = 0;
static int media_mf_state = 0; /* 0 = not started, 1 = started, -1 = failed */
static int media_mf_lock_ready = 0;
static CRITICAL_SECTION media_mf_lock;

static void media_ensure_locks(void)
{
    /* Called from the JS thread before any player thread starts. */
    if (!media_slots_lock_ready) {
        InitializeCriticalSection(&media_slots_lock);
        media_slots_lock_ready = 1;
    }
    if (!media_mf_lock_ready) {
        InitializeCriticalSection(&media_mf_lock);
        media_mf_lock_ready = 1;
    }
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
    if (!(value >= 0.0)) return 0.0; /* also catches NaN */
    if (duration > 0.0 && value > duration) return duration;
    return value;
}

static double media_now_seconds(HollowMedia *m, double base_pos, ULONGLONG clock_start)
{
    double elapsed = (double)(GetTickCount64() - clock_start) / 1000.0;
    double pos = base_pos + (elapsed > 0.0 ? elapsed : 0.0);
    return media_clamp_time(pos, m->duration);
}

static void media_set_error_locked(HollowMedia *m, const char *message)
{
    m->state = HMEDIA_ERROR;
    m->want_playing = 0;
    lstrcpynA(m->error, message && *message ? message : "Media playback failed.", HOLLOW_MEDIA_ERROR_MAX);
}

static void media_set_error(HollowMedia *m, const char *message)
{
    EnterCriticalSection(&m->lock);
    media_set_error_locked(m, message);
    LeaveCriticalSection(&m->lock);
}

static void media_close_reader(HollowMedia *m)
{
    if (m->pending_frame) {
        m->pending_frame->lpVtbl->Release(m->pending_frame);
        m->pending_frame = NULL;
    }
    if (m->reader) {
        m->reader->lpVtbl->Release(m->reader);
        m->reader = NULL;
    }
    m->eof_after_pending = 0;
    m->video_eof = 0;
}

static void media_wave_reap(HollowMedia *m, int all)
{
    HollowWaveBuf **link = &m->audio_buffers;
    while (*link) {
        HollowWaveBuf *item = *link;
        int done = all || (item->hdr && (item->hdr->dwFlags & WHDR_DONE));
        if (!done) {
            link = &item->next;
            continue;
        }
        if (m->wave_open && item->hdr) {
            waveOutUnprepareHeader(m->wave, item->hdr, sizeof(WAVEHDR));
        }
        if (item->hdr) {
            free(item->hdr->lpData);
            free(item->hdr);
        }
        *link = item->next;
        free(item);
        if (m->audio_pending > 0) m->audio_pending--;
    }
}

static void media_wave_close(HollowMedia *m)
{
    if (m->wave_open) {
        waveOutReset(m->wave);
        media_wave_reap(m, 1);
        waveOutClose(m->wave);
        m->wave = NULL;
        m->wave_open = 0;
    } else {
        media_wave_reap(m, 1);
    }
    m->audio_pending = 0;
    m->audio_eof = 0;
}

static void media_apply_volume(HollowMedia *m, int muted, float volume)
{
    if (!m->wave_open) return;
    if (m->applied_muted == muted && m->applied_volume == volume) return;
    m->applied_muted = muted;
    m->applied_volume = volume;
    DWORD level = 0;
    if (!muted) {
        float v = volume;
        if (!(v >= 0.0f)) v = 0.0f;
        if (v > 1.0f) v = 1.0f;
        level = (DWORD)(v * 65535.0f + 0.5f);
    }
    waveOutSetVolume(m->wave, (level << 16) | level);
}

static int media_ensure_mf(void)
{
    media_ensure_locks();
    EnterCriticalSection(&media_mf_lock);
    if (media_mf_state == 0) {
        HRESULT hr = MFStartup(MF_VERSION, MFSTARTUP_LITE);
        media_mf_state = SUCCEEDED(hr) ? 1 : -1;
    }
    int ok = media_mf_state == 1;
    LeaveCriticalSection(&media_mf_lock);
    return ok;
}

static void media_format_error(char *out, size_t cap, const char *stage, HRESULT hr)
{
    snprintf(out, cap, "%s failed (0x%08lX).", stage, (unsigned long)hr);
}

/* Opens the source and configures either PCM audio or RGB32 video. */
static int media_open_source(HollowMedia *m, double start_time, char *error, size_t error_cap)
{
    WCHAR *wide = utf8_to_wide_alloc(m->src);
    if (!wide) {
        snprintf(error, error_cap, "Media path is not valid UTF-8.");
        return 0;
    }

    IMFAttributes *attrs = NULL;
    HRESULT hr = MFCreateAttributes(&attrs, 2);
    if (SUCCEEDED(hr) && attrs && m->kind == 1) {
        attrs->lpVtbl->SetUINT32(attrs, &MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, TRUE);
    }
    if (FAILED(hr) || !attrs) {
        free(wide);
        media_format_error(error, error_cap, "Media Foundation attributes", hr);
        return 0;
    }

    IMFSourceReader *reader = NULL;
    hr = MFCreateSourceReaderFromURL(wide, attrs, &reader);
    attrs->lpVtbl->Release(attrs);
    free(wide);
    if (FAILED(hr) || !reader) {
        media_format_error(error, error_cap, "Opening media source", hr);
        return 0;
    }

    hr = reader->lpVtbl->SetStreamSelection(reader, (DWORD)MF_SOURCE_READER_ALL_STREAMS, FALSE);
    if (SUCCEEDED(hr)) {
        DWORD stream = m->kind == 1 ? (DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM
                                    : (DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM;
        hr = reader->lpVtbl->SetStreamSelection(reader, stream, TRUE);
    }

    IMFMediaType *want = NULL;
    IMFMediaType *actual = NULL;
    if (SUCCEEDED(hr)) hr = MFCreateMediaType(&want);
    if (SUCCEEDED(hr)) {
        want->lpVtbl->SetGUID(want, &MF_MT_MAJOR_TYPE, m->kind == 1 ? &MFMediaType_Video : &MFMediaType_Audio);
        want->lpVtbl->SetGUID(want, &MF_MT_SUBTYPE, m->kind == 1 ? &MFVideoFormat_RGB32 : &MFAudioFormat_PCM);
        if (m->kind == 0) {
            /* Ask for a common playback format first; if resampling is unavailable
               fall back to a partial PCM request and take the native rate. */
            want->lpVtbl->SetUINT32(want, &MF_MT_AUDIO_NUM_CHANNELS, 2);
            want->lpVtbl->SetUINT32(want, &MF_MT_AUDIO_SAMPLES_PER_SECOND, 48000);
            want->lpVtbl->SetUINT32(want, &MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
        }
        hr = reader->lpVtbl->SetCurrentMediaType(
            reader, m->kind == 1 ? (DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM
                                 : (DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM,
            NULL, want);
    }
    if (want) want->lpVtbl->Release(want);

    if (FAILED(hr) && m->kind == 0) {
        want = NULL;
        hr = MFCreateMediaType(&want);
        if (SUCCEEDED(hr)) {
            want->lpVtbl->SetGUID(want, &MF_MT_MAJOR_TYPE, &MFMediaType_Audio);
            want->lpVtbl->SetGUID(want, &MF_MT_SUBTYPE, &MFAudioFormat_PCM);
            hr = reader->lpVtbl->SetCurrentMediaType(reader, (DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, NULL, want);
        }
        if (want) want->lpVtbl->Release(want);
    }
    if (FAILED(hr)) {
        reader->lpVtbl->Release(reader);
        media_format_error(error, error_cap, m->kind == 1 ? "Configuring video decoder" : "Configuring audio decoder", hr);
        return 0;
    }

    hr = reader->lpVtbl->GetCurrentMediaType(
        reader, m->kind == 1 ? (DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM
                             : (DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM,
        &actual);
    if (FAILED(hr) || !actual) {
        reader->lpVtbl->Release(reader);
        media_format_error(error, error_cap, "Reading media format", hr);
        return 0;
    }

    if (m->kind == 1) {
        UINT64 size = 0;
        if (FAILED(actual->lpVtbl->GetUINT64(actual, &MF_MT_FRAME_SIZE, &size)) || size == 0) {
            actual->lpVtbl->Release(actual);
            reader->lpVtbl->Release(reader);
            snprintf(error, error_cap, "Video stream has no frame size.");
            return 0;
        }
        int w = (int)(size >> 32);
        int h = (int)(size & 0xFFFFFFFFu);
        if (w <= 0 || h <= 0 || w > 16384 || h > 16384) {
            actual->lpVtbl->Release(actual);
            reader->lpVtbl->Release(reader);
            snprintf(error, error_cap, "Video frame size is not supported.");
            return 0;
        }
        EnterCriticalSection(&m->lock);
        m->width = w;
        m->height = h;
        LeaveCriticalSection(&m->lock);
    } else {
        UINT32 channels = 0, rate = 0, bits = 0, block = 0, avg = 0;
        actual->lpVtbl->GetUINT32(actual, &MF_MT_AUDIO_NUM_CHANNELS, &channels);
        actual->lpVtbl->GetUINT32(actual, &MF_MT_AUDIO_SAMPLES_PER_SECOND, &rate);
        actual->lpVtbl->GetUINT32(actual, &MF_MT_AUDIO_BITS_PER_SAMPLE, &bits);
        actual->lpVtbl->GetUINT32(actual, &MF_MT_AUDIO_BLOCK_ALIGNMENT, &block);
        actual->lpVtbl->GetUINT32(actual, &MF_MT_AUDIO_AVG_BYTES_PER_SECOND, &avg);
        actual->lpVtbl->Release(actual);
        actual = NULL;
        if (channels == 0 || rate == 0 || bits == 0) {
            reader->lpVtbl->Release(reader);
            snprintf(error, error_cap, "Audio stream did not report a PCM format.");
            return 0;
        }
        if (block == 0) block = channels * (bits / 8);
        if (avg == 0) avg = rate * block;
        ZeroMemory(&m->wfx, sizeof(m->wfx));
        m->wfx.wFormatTag = WAVE_FORMAT_PCM;
        m->wfx.nChannels = (WORD)channels;
        m->wfx.nSamplesPerSec = rate;
        m->wfx.wBitsPerSample = (WORD)bits;
        m->wfx.nBlockAlign = (WORD)block;
        m->wfx.nAvgBytesPerSec = avg;
        m->wfx.cbSize = 0;
    }
    if (actual) actual->lpVtbl->Release(actual);

    /* Duration (may be absent for streams; 0 means unknown). */
    double duration = 0.0;
    PROPVARIANT prop;
    ZeroMemory(&prop, sizeof(prop));
    hr = reader->lpVtbl->GetPresentationAttribute(reader, (DWORD)MF_SOURCE_READER_MEDIASOURCE, &MF_PD_DURATION, &prop);
    if (SUCCEEDED(hr)) {
        if (prop.vt == VT_UI8) duration = (double)prop.uhVal.QuadPart / 10000000.0;
        else if (prop.vt == VT_I8) duration = (double)prop.hVal.QuadPart / 10000000.0;
        if (!(duration > 0.0) || duration > 7.0 * 24.0 * 3600.0) duration = 0.0;
    }
    EnterCriticalSection(&m->lock);
    if (duration > 0.0) m->duration = duration;
    LeaveCriticalSection(&m->lock);

    if (start_time > 0.0) {
        PROPVARIANT pos;
        ZeroMemory(&pos, sizeof(pos));
        pos.vt = VT_I8;
        pos.hVal.QuadPart = (LONGLONG)(start_time * 10000000.0 + 0.5);
        hr = reader->lpVtbl->SetCurrentPosition(reader, &GUID_NULL, &pos);
        if (FAILED(hr)) {
            reader->lpVtbl->Release(reader);
            media_format_error(error, error_cap, "Seeking media source", hr);
            return 0;
        }
    }

    m->reader = reader;
    return 1;
}

static int media_open_audio_device(HollowMedia *m, char *error, size_t error_cap)
{
    if (m->wave_open) return 1;
    MMRESULT res = waveOutOpen(&m->wave, WAVE_MAPPER, &m->wfx, 0, 0, CALLBACK_NULL);
    if (res != MMSYSERR_NOERROR || !m->wave) {
        snprintf(error, error_cap, "No audio output device is available (waveOut error %u).", (unsigned)res);
        return 0;
    }
    m->wave_open = 1;
    m->applied_muted = !m->muted; /* force an update on the next loop pass */
    media_apply_volume(m, m->muted, m->volume);
    return 1;
}

static int media_store_video_frame(HollowMedia *m, IMFSample *sample)
{
    IMFMediaBuffer *buffer = NULL;
    HRESULT hr = sample->lpVtbl->ConvertToContiguousBuffer(sample, &buffer);
    if (FAILED(hr) || !buffer) return 0;

    BYTE *data = NULL;
    DWORD max_len = 0, cur_len = 0;
    hr = buffer->lpVtbl->Lock(buffer, &data, &max_len, &cur_len);
    if (FAILED(hr) || !data) {
        buffer->lpVtbl->Release(buffer);
        return 0;
    }

    int w = m->width > 0 ? m->width : 0;
    int h = m->height > 0 ? m->height : 0;
    /* width/height are set during open; re-read under the state lock for safety. */
    EnterCriticalSection(&m->lock);
    w = m->width;
    h = m->height;
    LeaveCriticalSection(&m->lock);

    int stride = w * 4;
    if ((DWORD)stride * (DWORD)h > cur_len && (size_t)w * (size_t)h * 4 > (size_t)cur_len) {
        buffer->lpVtbl->Unlock(buffer);
        buffer->lpVtbl->Release(buffer);
        return 0;
    }

    EnterCriticalSection(&m->frame_lock);
    if (m->frame_w != w || m->frame_h != h || !m->frame_rgb) {
        unsigned char *next = (unsigned char *)realloc(m->frame_rgb, (size_t)w * (size_t)h * 4);
        if (next) {
            m->frame_rgb = next;
            m->frame_w = w;
            m->frame_h = h;
        }
    }
    if (m->frame_rgb && m->frame_w == w && m->frame_h == h) {
        /* RGB32 samples are top-down with a positive default stride here. */
        for (int row = 0; row < h; row++) {
            memcpy(m->frame_rgb + (size_t)row * stride, data + (size_t)row * stride, (size_t)stride);
        }
    }
    LeaveCriticalSection(&m->frame_lock);

    buffer->lpVtbl->Unlock(buffer);
    buffer->lpVtbl->Release(buffer);

    EnterCriticalSection(&m->lock);
    m->has_frame = 1;
    LeaveCriticalSection(&m->lock);
    return 1;
}

static void media_clear_frame(HollowMedia *m)
{
    EnterCriticalSection(&m->lock);
    m->has_frame = 0;
    LeaveCriticalSection(&m->lock);
}

static void media_worker_seek(HollowMedia *m, double target, int state_after, int clear_frame)
{
    EnterCriticalSection(&m->lock);
    double duration = m->duration;
    target = media_clamp_time(target, duration);
    LeaveCriticalSection(&m->lock);

    media_close_reader(m);
    if (m->wave_open) {
        waveOutReset(m->wave);
        media_wave_reap(m, 1);
    }
    m->audio_eof = 0;
    m->audio_pending = 0;
    m->preview_pending = 0;
    if (clear_frame) media_clear_frame(m);

    char error[HOLLOW_MEDIA_ERROR_MAX] = {0};
    if (!media_open_source(m, target, error, sizeof(error))) {
        media_set_error(m, error);
        return;
    }
    if (m->kind == 0 && !media_open_audio_device(m, error, sizeof(error))) {
        media_set_error(m, error);
        return;
    }

    EnterCriticalSection(&m->lock);
    m->position = target;
    m->base_pos = target;
    m->clock_start = GetTickCount64();
    if (state_after >= 0) m->state = state_after;
    if (m->kind == 1 && m->state != HMEDIA_PLAYING) m->preview_pending = 1;
    LeaveCriticalSection(&m->lock);
}

static int media_wave_write_chunks(HollowMedia *m, const BYTE *data, DWORD length)
{
    DWORD rate = m->wfx.nAvgBytesPerSec ? m->wfx.nAvgBytesPerSec : 1;
    DWORD align = m->wfx.nBlockAlign ? m->wfx.nBlockAlign : 1;
    DWORD chunk = rate / 20; /* ~50 ms of audio */
    if (chunk < 1024) chunk = 1024;
    if (chunk > 32768) chunk = 32768;
    chunk -= chunk % align;
    if (chunk == 0) chunk = align;

    DWORD offset = 0;
    while (offset < length) {
        DWORD size = length - offset;
        if (size > chunk) size = chunk;
        size -= size % align;
        if (size == 0) break;
        WAVEHDR *hdr = (WAVEHDR *)calloc(1, sizeof(WAVEHDR));
        BYTE *copy = (BYTE *)malloc(size);
        HollowWaveBuf *item = (HollowWaveBuf *)calloc(1, sizeof(HollowWaveBuf));
        if (!hdr || !copy || !item) {
            free(hdr); free(copy); free(item);
            return 0;
        }
        memcpy(copy, data + offset, size);
        hdr->lpData = (LPSTR)copy;
        hdr->dwBufferLength = size;
        MMRESULT res = waveOutPrepareHeader(m->wave, hdr, sizeof(WAVEHDR));
        if (res == MMSYSERR_NOERROR) res = waveOutWrite(m->wave, hdr, sizeof(WAVEHDR));
        if (res != MMSYSERR_NOERROR) {
            waveOutUnprepareHeader(m->wave, hdr, sizeof(WAVEHDR));
            free(copy); free(hdr); free(item);
            return 0;
        }
        item->hdr = hdr;
        item->next = NULL;
        HollowWaveBuf **link = &m->audio_buffers;
        while (*link) link = &(*link)->next;
        *link = item;
        m->audio_pending++;
        offset += size;
    }
    return 1;
}

/* Streams decoded audio into waveOut. Returns 0 on a fatal error. */
static int media_audio_pump(HollowMedia *m)
{
    media_wave_reap(m, 0);
    const int max_pending = 6;
    while (m->audio_pending < max_pending && !m->audio_eof) {
        DWORD index = 0, flags = 0;
        LONGLONG timestamp = 0;
        IMFSample *sample = NULL;
        HRESULT hr = m->reader->lpVtbl->ReadSample(
            m->reader, (DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, 0,
            &index, &flags, &timestamp, &sample);
        if (FAILED(hr)) {
            char decode_error[96];
            media_format_error(decode_error, sizeof(decode_error), "Decoding audio", hr);
            media_set_error(m, decode_error);
            return 0;
        }
        if (flags & MF_SOURCE_READERF_ERROR) {
            media_set_error(m, "Decoding audio failed.");
            return 0;
        }
        if (sample) {
            IMFMediaBuffer *buffer = NULL;
            hr = sample->lpVtbl->ConvertToContiguousBuffer(sample, &buffer);
            if (SUCCEEDED(hr) && buffer) {
                BYTE *data = NULL;
                DWORD max_len = 0, cur_len = 0;
                hr = buffer->lpVtbl->Lock(buffer, &data, &max_len, &cur_len);
                if (SUCCEEDED(hr) && data && cur_len > 0) {
                    if (!media_wave_write_chunks(m, data, cur_len)) {
                        buffer->lpVtbl->Unlock(buffer);
                        buffer->lpVtbl->Release(buffer);
                        sample->lpVtbl->Release(sample);
                        media_set_error(m, "Audio output device rejected playback data.");
                        return 0;
                    }
                }
                if (SUCCEEDED(hr)) buffer->lpVtbl->Unlock(buffer);
                buffer->lpVtbl->Release(buffer);
            }
            sample->lpVtbl->Release(sample);
        }
        if (flags & MF_SOURCE_READERF_ENDOFSTREAM) {
            m->audio_eof = 1;
            break;
        }
        if (!sample) break; /* stream tick; let the worker loop service commands */
    }
    return 1;
}

/* Decodes and paces video frames. Returns 0 when the worker should reset/seek. */
static void media_video_pump(HollowMedia *m)
{
    EnterCriticalSection(&m->lock);
    int playing = m->state == HMEDIA_PLAYING;
    int preview = !playing && m->preview_pending;
    double clock = playing ? media_now_seconds(m, m->base_pos, m->clock_start) : m->position;
    LeaveCriticalSection(&m->lock);

    if (preview) {
        DWORD index = 0, flags = 0;
        LONGLONG timestamp = 0;
        IMFSample *sample = NULL;
        HRESULT hr = m->reader->lpVtbl->ReadSample(
            m->reader, (DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM, 0,
            &index, &flags, &timestamp, &sample);
        if (FAILED(hr) || (flags & MF_SOURCE_READERF_ERROR)) {
            EnterCriticalSection(&m->lock);
            m->preview_pending = 0;
            LeaveCriticalSection(&m->lock);
            return;
        }
        if (sample) {
            media_store_video_frame(m, sample);
            sample->lpVtbl->Release(sample);
        }
        EnterCriticalSection(&m->lock);
        m->preview_pending = 0;
        LeaveCriticalSection(&m->lock);
        return;
    }

    if (!playing) return;

    if (m->pending_frame) {
        if (m->pending_frame_ts <= clock + 0.005) {
            media_store_video_frame(m, m->pending_frame);
            m->pending_frame->lpVtbl->Release(m->pending_frame);
            m->pending_frame = NULL;
            if (m->eof_after_pending) {
                m->eof_after_pending = 0;
                m->video_eof = 1;
            }
        }
    } else if (!m->video_eof) {
        DWORD index = 0, flags = 0;
        LONGLONG timestamp = 0;
        IMFSample *sample = NULL;
        HRESULT hr = m->reader->lpVtbl->ReadSample(
            m->reader, (DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM, 0,
            &index, &flags, &timestamp, &sample);
        if (FAILED(hr) || (flags & MF_SOURCE_READERF_ERROR)) {
            media_set_error(m, "Decoding video failed.");
            return;
        }
        if (sample) {
            double ts = (double)timestamp / 10000000.0;
            if (ts < 0.0) ts = 0.0;
            if (ts <= clock + 0.005) {
                media_store_video_frame(m, sample);
                sample->lpVtbl->Release(sample);
            } else {
                m->pending_frame = sample;
                m->pending_frame_ts = ts;
                if (flags & MF_SOURCE_READERF_ENDOFSTREAM) m->eof_after_pending = 1;
            }
        } else if (flags & MF_SOURCE_READERF_ENDOFSTREAM) {
            m->video_eof = 1;
        }
    }

    EnterCriticalSection(&m->lock);
    if (m->state == HMEDIA_PLAYING) {
        double now = media_now_seconds(m, m->base_pos, m->clock_start);
        if (!m->video_eof && !(m->eof_after_pending && m->pending_frame)) {
            if (now > m->position) m->position = now;
        }
    }
    LeaveCriticalSection(&m->lock);

    if (m->video_eof && !m->pending_frame) {
        EnterCriticalSection(&m->lock);
        int loop = m->loop;
        double duration = m->duration;
        LeaveCriticalSection(&m->lock);
        if (loop) {
            media_worker_seek(m, 0.0, HMEDIA_PLAYING, 0);
        } else {
            EnterCriticalSection(&m->lock);
            if (duration > 0.0) m->position = duration;
            m->state = HMEDIA_ENDED;
            m->want_playing = 0;
            LeaveCriticalSection(&m->lock);
        }
    }
}

static void media_audio_check_end(HollowMedia *m)
{
    media_wave_reap(m, 0);
    if (!m->audio_eof || m->audio_pending > 0) return;
    EnterCriticalSection(&m->lock);
    int loop = m->loop;
    double duration = m->duration;
    LeaveCriticalSection(&m->lock);
    if (loop) {
        media_worker_seek(m, 0.0, HMEDIA_PLAYING, 0);
    } else {
        EnterCriticalSection(&m->lock);
        if (duration > 0.0) m->position = duration;
        m->state = HMEDIA_ENDED;
        m->want_playing = 0;
        LeaveCriticalSection(&m->lock);
        if (m->wave_open) waveOutPause(m->wave);
    }
}

static DWORD WINAPI media_worker_proc(LPVOID arg)
{
    HollowMedia *m = (HollowMedia *)arg;
    CoInitializeEx(NULL, COINIT_MULTITHREADED);
    if (!media_ensure_mf()) {
        media_set_error(m, "Windows Media Foundation could not be started.");
        CoUninitialize();
        return 0;
    }

    char error[HOLLOW_MEDIA_ERROR_MAX] = {0};
    EnterCriticalSection(&m->lock);
    double start = m->seek_pending ? m->seek_time : m->position;
    LeaveCriticalSection(&m->lock);
    if (!media_open_source(m, start, error, sizeof(error))) {
        media_set_error(m, error);
        CoUninitialize();
        return 1;
    }
    if (m->kind == 0 && !media_open_audio_device(m, error, sizeof(error))) {
        media_set_error(m, error);
        CoUninitialize();
        return 1;
    }

    EnterCriticalSection(&m->lock);
    m->base_pos = start;
    m->clock_start = GetTickCount64();
    m->position = start;
    m->state = m->want_playing ? HMEDIA_PLAYING : HMEDIA_PAUSED;
    if (m->kind == 1 && m->state == HMEDIA_PAUSED) m->preview_pending = 1;
    LeaveCriticalSection(&m->lock);

    for (;;) {
        EnterCriticalSection(&m->lock);
        int shutdown = m->shutdown;
        int stop_pending = m->stop_pending;
        int seek_pending = m->seek_pending;
        double seek_time = m->seek_time;
        int want_playing = m->want_playing;
        int muted = m->muted;
        float volume = m->volume;
        int state = m->state;
        LeaveCriticalSection(&m->lock);

        if (shutdown) break;

        if (stop_pending) {
            EnterCriticalSection(&m->lock);
            m->stop_pending = 0;
            m->seek_pending = 0;
            m->want_playing = 0;
            m->state = HMEDIA_STOPPED;
            LeaveCriticalSection(&m->lock);
            m->preview_pending = 0;
            media_worker_seek(m, 0.0, HMEDIA_STOPPED, 1);
            continue;
        }

        if (seek_pending) {
            EnterCriticalSection(&m->lock);
            m->seek_pending = 0;
            LeaveCriticalSection(&m->lock);
            int next = want_playing ? HMEDIA_PLAYING : HMEDIA_PAUSED;
            media_worker_seek(m, seek_time, next, 1);
            continue;
        }

        /* Keep loop/volume flags fresh even when nothing else changed. */
        if (state == HMEDIA_ERROR) {
            WaitForSingleObject(m->wake_event, 25);
            continue;
        }

        if (m->kind == 0) media_apply_volume(m, muted, volume);

        if (want_playing && state != HMEDIA_PLAYING && state != HMEDIA_LOADING) {
            EnterCriticalSection(&m->lock);
            m->state = HMEDIA_PLAYING;
            /* Audio position comes from waveOutGetPosition (bytes since the
               last reset), so its byte base must stay at the seek target.
               Video uses a wall clock that restarts at the paused position. */
            if (m->kind == 1) {
                m->base_pos = m->position;
                m->clock_start = GetTickCount64();
            }
            m->error[0] = '\0';
            LeaveCriticalSection(&m->lock);
            if (m->kind == 0 && m->wave_open) waveOutRestart(m->wave);
            state = HMEDIA_PLAYING;
        } else if (!want_playing && state == HMEDIA_PLAYING) {
            EnterCriticalSection(&m->lock);
            m->position = media_now_seconds(m, m->base_pos, m->clock_start);
            m->state = HMEDIA_PAUSED;
            m->error[0] = '\0';
            LeaveCriticalSection(&m->lock);
            if (m->kind == 0 && m->wave_open) waveOutPause(m->wave);
            state = HMEDIA_PAUSED;
        }

        if (state == HMEDIA_PLAYING) {
            if (m->kind == 1) {
                media_video_pump(m);
            } else {
                if (m->wave_open && !m->audio_eof) {
                    if (!media_audio_pump(m)) {
                        WaitForSingleObject(m->wake_event, 25);
                        continue;
                    }
                }
                if (m->wave_open) {
                    MMTIME mm;
                    ZeroMemory(&mm, sizeof(mm));
                    mm.wType = TIME_BYTES;
                    double pos = m->position;
                    if (waveOutGetPosition(m->wave, &mm, sizeof(mm)) == MMSYSERR_NOERROR) {
                        pos = m->base_pos + (double)mm.u.cb / (double)(m->wfx.nAvgBytesPerSec ? m->wfx.nAvgBytesPerSec : 1);
                    } else {
                        pos = media_now_seconds(m, m->base_pos, m->clock_start);
                    }
                    pos = media_clamp_time(pos, m->duration);
                    if (pos > m->position) {
                        EnterCriticalSection(&m->lock);
                        m->position = pos;
                        LeaveCriticalSection(&m->lock);
                    }
                }
                media_audio_check_end(m);
            }
        } else if (m->kind == 1 && state == HMEDIA_PAUSED && m->preview_pending) {
            media_video_pump(m);
        }

        DWORD wait_ms = 5;
        EnterCriticalSection(&m->lock);
        int now_state = m->state;
        LeaveCriticalSection(&m->lock);
        if (now_state != HMEDIA_PLAYING && !(m->kind == 1 && m->preview_pending)) wait_ms = 25;
        WaitForSingleObject(m->wake_event, wait_ms);
    }

    media_close_reader(m);
    media_wave_close(m);
    CoUninitialize();
    return 0;
}

/* ---------------------------------------------------------
   Public native media API
--------------------------------------------------------- */

HOLLOW_EXPORT int hollow_media_create(
    int kind, const char *src, int auto_play, int loop, int muted, float volume, float start_time)
{
    if (!src || !*src) return 0;
    media_ensure_locks();

    EnterCriticalSection(&media_slots_lock);
    int slot = -1;
    for (int i = 0; i < HOLLOW_MEDIA_MAX; i++) {
        if (!media_slots[i]) { slot = i; break; }
    }
    if (slot < 0) {
        LeaveCriticalSection(&media_slots_lock);
        return 0;
    }
    HollowMedia *m = (HollowMedia *)calloc(1, sizeof(HollowMedia));
    if (!m) {
        LeaveCriticalSection(&media_slots_lock);
        return 0;
    }
    size_t src_len = strlen(src);
    m->src = (char *)malloc(src_len + 1);
    if (!m->src) {
        free(m);
        LeaveCriticalSection(&media_slots_lock);
        return 0;
    }
    memcpy(m->src, src, src_len + 1);
    m->kind = kind == 1 ? 1 : 0;
    InitializeCriticalSection(&m->lock);
    InitializeCriticalSection(&m->frame_lock);
    m->state = HMEDIA_LOADING;
    m->want_playing = auto_play ? 1 : 0;
    m->loop = loop ? 1 : 0;
    m->muted = muted ? 1 : 0;
    if (!(volume >= 0.0f)) volume = 0.0f;
    if (volume > 1.0f) volume = 1.0f;
    m->volume = volume;
    if (!(start_time >= 0.0f)) start_time = 0.0f;
    m->position = start_time;
    m->applied_volume = -1.0f;
    m->wake_event = CreateEventW(NULL, FALSE, FALSE, NULL);
    if (!m->wake_event) {
        DeleteCriticalSection(&m->frame_lock);
        DeleteCriticalSection(&m->lock);
        free(m->src);
        free(m);
        LeaveCriticalSection(&media_slots_lock);
        return 0;
    }
    media_slots[slot] = m;
    int id = slot + 1;
    LeaveCriticalSection(&media_slots_lock);

    m->thread = CreateThread(NULL, 0, media_worker_proc, m, 0, NULL);
    if (!m->thread) {
        EnterCriticalSection(&media_slots_lock);
        media_slots[slot] = NULL;
        LeaveCriticalSection(&media_slots_lock);
        CloseHandle(m->wake_event);
        DeleteCriticalSection(&m->frame_lock);
        DeleteCriticalSection(&m->lock);
        free(m->src);
        free(m);
        return 0;
    }
    return id;
}

static HollowMedia *media_lookup(int id)
{
    if (!media_slots_lock_ready || id <= 0 || id > HOLLOW_MEDIA_MAX) return NULL;
    return media_slots[id - 1];
}

static void media_signal(HollowMedia *m)
{
    if (m && m->wake_event) SetEvent(m->wake_event);
}

HOLLOW_EXPORT void hollow_media_destroy(int id)
{
    if (!media_slots_lock_ready) return;
    EnterCriticalSection(&media_slots_lock);
    HollowMedia *m = media_lookup(id);
    if (m) media_slots[id - 1] = NULL;
    LeaveCriticalSection(&media_slots_lock);
    if (!m) return;

    EnterCriticalSection(&m->lock);
    m->shutdown = 1;
    m->want_playing = 0;
    LeaveCriticalSection(&m->lock);
    SetEvent(m->wake_event);
    if (m->thread) {
        WaitForSingleObject(m->thread, 5000);
        CloseHandle(m->thread);
    }
    CloseHandle(m->wake_event);
    DeleteCriticalSection(&m->frame_lock);
    DeleteCriticalSection(&m->lock);
    free(m->frame_rgb);
    free(m->src);
    free(m);
}

HOLLOW_EXPORT void hollow_media_play(int id)
{
    HollowMedia *m = media_lookup(id);
    if (!m) return;
    EnterCriticalSection(&m->lock);
    if (m->state != HMEDIA_ERROR && m->state != HMEDIA_LOADING) {
        if (m->state == HMEDIA_ENDED) {
            m->seek_pending = 1;
            m->seek_time = 0.0;
        }
        m->want_playing = 1;
    }
    LeaveCriticalSection(&m->lock);
    media_signal(m);
}

HOLLOW_EXPORT void hollow_media_pause(int id)
{
    HollowMedia *m = media_lookup(id);
    if (!m) return;
    EnterCriticalSection(&m->lock);
    m->want_playing = 0;
    LeaveCriticalSection(&m->lock);
    media_signal(m);
}

HOLLOW_EXPORT void hollow_media_stop(int id)
{
    HollowMedia *m = media_lookup(id);
    if (!m) return;
    EnterCriticalSection(&m->lock);
    if (m->state != HMEDIA_ERROR) {
        m->want_playing = 0;
        m->stop_pending = 1;
    }
    LeaveCriticalSection(&m->lock);
    media_signal(m);
}

HOLLOW_EXPORT void hollow_media_seek(int id, float seconds)
{
    HollowMedia *m = media_lookup(id);
    if (!m) return;
    EnterCriticalSection(&m->lock);
    if (m->state != HMEDIA_ERROR && m->state != HMEDIA_LOADING) {
        m->seek_time = media_clamp_time(seconds, m->duration);
        m->seek_pending = 1;
    }
    LeaveCriticalSection(&m->lock);
    media_signal(m);
}

HOLLOW_EXPORT void hollow_media_set_volume(int id, float volume)
{
    HollowMedia *m = media_lookup(id);
    if (!m) return;
    if (!(volume >= 0.0f)) volume = 0.0f;
    if (volume > 1.0f) volume = 1.0f;
    EnterCriticalSection(&m->lock);
    m->volume = volume;
    LeaveCriticalSection(&m->lock);
    media_signal(m);
}

HOLLOW_EXPORT void hollow_media_set_muted(int id, int muted)
{
    HollowMedia *m = media_lookup(id);
    if (!m) return;
    EnterCriticalSection(&m->lock);
    m->muted = muted ? 1 : 0;
    LeaveCriticalSection(&m->lock);
    media_signal(m);
}

HOLLOW_EXPORT void hollow_media_set_loop(int id, int loop)
{
    HollowMedia *m = media_lookup(id);
    if (!m) return;
    EnterCriticalSection(&m->lock);
    m->loop = loop ? 1 : 0;
    LeaveCriticalSection(&m->lock);
    media_signal(m);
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
    if (!media_slots_lock_ready) return 0;

    EnterCriticalSection(&media_slots_lock);
    HollowMedia *m = media_lookup(id);
    if (!m) {
        LeaveCriticalSection(&media_slots_lock);
        return 0;
    }
    EnterCriticalSection(&m->lock);
    int state = m->state;
    double position = m->position;
    double duration = m->duration;
    float volume = m->volume;
    int muted = m->muted;
    int loop = m->loop;
    int width = m->width;
    int height = m->height;
    int has_frame = m->has_frame;
    char error[HOLLOW_MEDIA_ERROR_MAX];
    memcpy(error, m->error, sizeof(error));
    error[HOLLOW_MEDIA_ERROR_MAX - 1] = '\0';
    LeaveCriticalSection(&m->lock);
    LeaveCriticalSection(&media_slots_lock);

    char escaped[HOLLOW_MEDIA_ERROR_MAX * 2];
    escaped[0] = '\0';
    if (error[0]) media_json_escape(escaped, sizeof(escaped), error);
    snprintf(buffer, (size_t)capacity,
        "{\"state\":\"%s\",\"position\":%.4f,\"duration\":%.4f,"
        "\"volume\":%.4f,\"muted\":%s,\"loop\":%s,"
        "\"videoWidth\":%d,\"videoHeight\":%d,\"frame\":%s%s%s%s}",
        media_state_name(state), position, duration, (double)volume,
        muted ? "true" : "false", loop ? "true" : "false",
        width, height, (has_frame && width > 0) ? "true" : "false",
        escaped[0] ? ",\"error\":" : "", escaped[0] ? escaped : "",
        "");
    return 1;
}

/* Queues a video surface. hollow_cmd_at() carries src_w = -id so the
   Windows renderer can replay the latest decoded frame during every WM_PAINT. */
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
    c->clip_x = 0; c->clip_y = 0; c->clip_w = 0; c->clip_h = 0;
}

/* Draws the newest decoded frame into dc at device-pixel coordinates. */
static void hollow_media_render_frame(HDC dc, int id, int x, int y, int w, int h)
{
    if (!media_slots_lock_ready || id <= 0 || w <= 0 || h <= 0) return;
    EnterCriticalSection(&media_slots_lock);
    HollowMedia *m = media_lookup(id);
    if (!m || m->kind != 1) {
        LeaveCriticalSection(&media_slots_lock);
        return;
    }
    EnterCriticalSection(&m->frame_lock);
    if (m->frame_rgb && m->frame_w > 0 && m->frame_h > 0) {
        BITMAPINFO bmi;
        ZeroMemory(&bmi, sizeof(bmi));
        bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
        bmi.bmiHeader.biWidth = m->frame_w;
        bmi.bmiHeader.biHeight = -m->frame_h;
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = BI_RGB;
        SetStretchBltMode(dc, COLORONCOLOR);
        StretchDIBits(dc, x, y, w, h, 0, 0, m->frame_w, m->frame_h,
            m->frame_rgb, &bmi, DIB_RGB_COLORS, SRCCOPY);
    }
    LeaveCriticalSection(&m->frame_lock);
    LeaveCriticalSection(&media_slots_lock);
}

/* Called from hollow_poll_events: invalidate the window while a video is
   playing so the next WM_PAINT shows the latest decoded frame. */
static void hollow_win32_media_tick(void)
{
    if (!window_handle || !media_slots_lock_ready) return;
    int invalidate = 0;
    EnterCriticalSection(&media_slots_lock);
    for (int i = 0; i < HOLLOW_MEDIA_MAX; i++) {
        HollowMedia *m = media_slots[i];
        if (!m || m->kind != 1) continue;
        EnterCriticalSection(&m->lock);
        int active = m->state == HMEDIA_PLAYING || (m->state == HMEDIA_PAUSED && m->preview_pending);
        LeaveCriticalSection(&m->lock);
        if (active) { invalidate = 1; break; }
    }
    LeaveCriticalSection(&media_slots_lock);
    if (invalidate) InvalidateRect(window_handle, NULL, FALSE);
}
