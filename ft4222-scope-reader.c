/*
 * ft4222-scope-reader.c — FT-710 spectrum scope reader for RigControl Web.
 *
 * The Yaesu FT-710 exposes a second USB device (FTDI FT4222, VID:0403 PID:601C)
 * alongside the CP2105 CAT serial port. This binary opens the FT4222 as an SPI
 * master, reads 4096-byte spectrum frames from the radio DSP, and writes NDJSON
 * to stdout for consumption by server/yaesuScope.ts.
 *
 * USB backend selection:
 *   Linux / macOS:
 *     Uses native libusb-1.0 (loaded at runtime via dlopen, zero link-time
 *     dependency) by default — no proprietary FTDI libft4222 download required.
 *     The FT4222H protocol itself is ft4222-usb.c, a clean-room module
 *     (docs/ft4222-cleanroom-log.md), compiled into this file below.
 *     Falls back to FTDI's libft4222 if libusb-1.0 is unavailable, or if
 *     FT4222_BACKEND=libft4222 is set in the environment.
 *   Windows:
 *     Loads FTDI's ftd2xx.dll + LibFT4222-64.dll from %APPDATA%\RigControl Web\
 *     (or exe dir), matching the stock Windows FTDI driver.
 *
 * stdout protocol:
 *   "OPEN_OK\n"            — startup success; frames follow
 *   "OPEN_ERROR: ...\n"    — startup failure; exits with code 1
 *   per frame (one JSON object per line):
 *     {"spanHz":N,"modeVariant":N,"centerHz":N,"lowHz":N,"highHz":N,"wf1":"<1700 hex chars>"}
 *
 * Build:
 *   Linux:   gcc -O2 -o bin/linux/ft4222-scope-reader ft4222-scope-reader.c -ldl
 *   macOS:   clang -O2 -o bin/mac/ft4222-scope-reader ft4222-scope-reader.c
 *   Windows: cl ft4222-scope-reader.c /Fe:bin\windows\ft4222-scope-reader.exe /O2 /nologo
 */

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* ---------- Platform-specific dynamic loading ---------- */

#ifdef _WIN32
#  include <windows.h>
typedef HMODULE lib_handle_t;
static lib_handle_t open_lib(const char *name)  { return LoadLibraryA(name); }
static void        close_lib(lib_handle_t h)    { if (h) FreeLibrary(h); }
static void       *get_sym(lib_handle_t h, const char *s) {
    FARPROC fp = GetProcAddress(h, s);
    void *p; memcpy(&p, &fp, sizeof(p)); return p;
}
static const char *lib_error(void) { return "see GetLastError()"; }
#else
#  include <dlfcn.h>
#  include <signal.h>
#  include <sys/time.h>
#  include <time.h>
#  include <unistd.h>
typedef void* lib_handle_t;
static lib_handle_t open_lib(const char *name)  { return dlopen(name, RTLD_LAZY); }
static void        close_lib(lib_handle_t h)    { if (h) dlclose(h); }
static void       *get_sym(lib_handle_t h, const char *s) { return dlsym(h, s); }
static const char *lib_error(void) { return dlerror(); }
#endif

/* ---------- Backend selection ---------- */

typedef enum {
    BACKEND_NONE = 0,
    BACKEND_LIBFT4222,
    BACKEND_LIBUSB
} backend_kind_t;

static backend_kind_t g_backend = BACKEND_NONE;

/* ---------- FTD2XX / FT4222 type definitions ---------- */

typedef void    *FT_HANDLE;
typedef uint32_t FT_STATUS;

#define FT_OK                  0
#define FT4222_OK              0
#define FT_OPEN_BY_DESCRIPTION 2

/* FT4222_SPIMaster_Init parameters */
#define SPI_IO_SINGLE  1   /* single-bit SPI */
#define CLK_DIV_64     6   /* system clock / 64: 60 MHz / 64 = 937.5 kHz SPI clock */
#define CLK_IDLE_HIGH  1
#define CLK_LEADING    0
#define SYS_CLK_60     0   /* FT4222_ClockRate index 0 = SYS_CLK_60 (60 MHz system clock),
                              * passed to FT4222_SetClock. Was misnamed SYS_CLK_24; the value
                              * (0) has never changed and must stay as it is. */

#define FT_PURGE_RX    1
#define FT_PURGE_TX    2

typedef FT_STATUS (*FT_OpenEx_fn)            (void*, uint32_t, FT_HANDLE*);
typedef FT_STATUS (*FT_Close_fn)             (FT_HANDLE);
typedef FT_STATUS (*FT_SetTimeouts_fn)       (FT_HANDLE, uint32_t, uint32_t);
typedef FT_STATUS (*FT_SetLatencyTimer_fn)   (FT_HANDLE, uint8_t);
typedef FT_STATUS (*FT4222_UnInitialize_fn)  (FT_HANDLE);
typedef FT_STATUS (*FT4222_SPIMaster_Init_fn)(FT_HANDLE, int, int, int, int, uint8_t);
typedef FT_STATUS (*FT4222_SPIMaster_SingleRead_fn)(FT_HANDLE, uint8_t*, uint16_t, uint16_t*, int);
typedef FT_STATUS (*FT_Purge_fn)             (FT_HANDLE, uint32_t);
typedef FT_STATUS (*FT4222_SetClock_fn)      (FT_HANDLE, int);

static FT_OpenEx_fn             pFT_OpenEx             = NULL;
static FT_Close_fn              pFT_Close              = NULL;
static FT_SetTimeouts_fn        pFT_SetTimeouts        = NULL;
static FT_SetLatencyTimer_fn    pFT_SetLatencyTimer    = NULL;
static FT4222_UnInitialize_fn   pFT4222_UnInitialize   = NULL;
static FT4222_SPIMaster_Init_fn pFT4222_SPIMaster_Init = NULL;
static FT4222_SPIMaster_SingleRead_fn pFT4222_SingleRead = NULL;
static FT_Purge_fn              pFT_Purge              = NULL;
static FT4222_SetClock_fn       pFT4222_SetClock       = NULL;

/* ---------- Frame layout ---------- */

#define FRAME_SIZE    4096
#define WF1_OFFSET    0
#define WF1_LENGTH    850

/*
 * data[150] field starts after: wf1(850) + wf2(850) + audio1fft(200) +
 * audio1scope(400) + audio2fft(200) + audio2scope(400) = 2900
 */
#define DATA_OFFSET   2900

/* sync pattern occupies bytes 4092-4095 */
#define SYNC_OFFSET   4092
static const uint8_t SYNC_BYTES[4] = { 0xFF, 0x01, 0xEE, 0x01 };

/* Span index 0-9 → total span in Hz (from FT-710 radio specifications) */
static const uint32_t SPAN_TABLE[10] = {
    1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000, 1000000
};

/* ---------- Globals ---------- */

static FT_HANDLE       g_device     = NULL;
static lib_handle_t    g_ft4222_lib = NULL;
static lib_handle_t    g_ftd2xx_lib = NULL;  /* Windows only */
static volatile int    g_running    = 1;
static volatile int    g_sig_count  = 0;
static uint8_t         g_frame[FRAME_SIZE];

/* ==========================================================================
 * Native libusb-1.0 backend (Linux / macOS)
 *
 * The FT4222H protocol lives in ft4222-usb.c, a clean-room module written
 * only from docs/ft4222-usb-protocol.md (a usbmon capture of FTDI's own
 * libft4222); see docs/ft4222-cleanroom-log.md. This file calls its public
 * ft4222u_* interface (ft4222-usb.h), plus the module's internal
 * load_libusb() and the struct ft4222u it fills, for the backend-selection
 * probe in lusb_library_available().
 * Nothing here changes the module. It is compiled into this translation unit
 * so every existing build command (Makefile-less gcc/clang one-liners in
 * scripts/, CI and Docker) keeps working unchanged.
 * ========================================================================== */

#ifndef _WIN32

/* ft4222-usb.c sets _POSIX_C_SOURCE for its own stand-alone build. Here the
 * system headers are already included with glibc's defaults (features.h has
 * run and its guards stop it running again), so its definition changes
 * nothing; drop ours first to avoid a redefinition warning. */
#ifdef _POSIX_C_SOURCE
#  undef _POSIX_C_SOURCE
#endif
#include "ft4222-usb.c"

/* Bound on one 4096-byte frame (about 35 ms at 937.5 kHz). */
#define LUSB_FRAME_TIMEOUT_MS  500
/* Recovery gap between close and reopen. Measured on the FT-710: an
 * immediate reopen never cleared a sync slip (0 of 296), while closing,
 * waiting at least 1 s and reopening cleared every one (8 of 8). See
 * docs/ft4222-cleanroom-log.md, "Long runs". */
#define LUSB_REOPEN_GAP_S      1

static struct ft4222u *g_lusb_dev = NULL;
/* Frame source; tests/ft4222-scope-reader.test.c swaps in a fake. */
static int (*lusb_read_frame)(struct ft4222u *, uint8_t *, int) = ft4222u_read_frame;

/* The module returns whole 4096-byte frames, but resync_frame() sometimes
 * asks for fewer bytes. Unused bytes are kept here and handed out first, so
 * the byte stream the reader sees stays contiguous (the module drops no
 * bytes between frames). */
static uint8_t g_lusb_buf[FT4222U_FRAME_SIZE];
static int     g_lusb_buf_pos = FT4222U_FRAME_SIZE;   /* == size: buffer empty */

/* Backend selection only: can libusb-1.0 be loaded with every symbol the
 * module needs? This is the one place this file reaches past ft4222-usb.h:
 * it calls the module's internal load_libusb() on a throwaway struct
 * ft4222u and closes the library it opened (possible because the module is
 * compiled into this file). Same library names, same checks, so the answer
 * matches what ft4222u_open() will find. */
static int lusb_library_available(void) {
    static struct ft4222u probe;
    memset(&probe, 0, sizeof probe);
    int rc = load_libusb(&probe);
    if (probe.lu.dl)
        dlclose(probe.lu.dl);
    memset(&probe, 0, sizeof probe);
    return rc == FT4222U_OK;
}

static void lusb_close_device(void) {
    ft4222u_close(g_lusb_dev);
    g_lusb_dev = NULL;
    g_lusb_buf_pos = FT4222U_FRAME_SIZE;
}

static int lusb_open_device(void) {
    char err[256] = "";
    int rc = ft4222u_open(&g_lusb_dev, err, sizeof err);
    if (rc != FT4222U_OK) {
        fprintf(stdout, "OPEN_ERROR: FT4222 (libusb) open failed: %s (%s)\n",
                err[0] ? err : "no details", ft4222u_strerror(rc));
        g_lusb_dev = NULL;
        return 0;
    }
    g_lusb_buf_pos = FT4222U_FRAME_SIZE;
    return 1;
}

static FT_STATUS lusb_spi_single_read(uint8_t *buf, uint16_t len, uint16_t *got) {
    *got = 0;
    if (!g_lusb_dev)
        return 4;   /* FT4222_IO_ERROR, as the libft4222 path would report */
    while (*got < len) {
        if (g_lusb_buf_pos >= FT4222U_FRAME_SIZE) {
            int rc = lusb_read_frame(g_lusb_dev, g_lusb_buf, LUSB_FRAME_TIMEOUT_MS);
            if (rc != FT4222U_OK) {
                fprintf(stderr, "[FT4222] libusb frame read failed: %s (%s)\n",
                        ft4222u_last_error(g_lusb_dev), ft4222u_strerror(rc));
                return 4;
            }
            g_lusb_buf_pos = 0;
        }
        int n = FT4222U_FRAME_SIZE - g_lusb_buf_pos;
        if (n > len - *got)
            n = len - *got;
        memcpy(buf + *got, g_lusb_buf + g_lusb_buf_pos, (size_t)n);
        g_lusb_buf_pos += n;
        *got = (uint16_t)(*got + n);
    }
    return FT_OK;
}

#endif /* !_WIN32 */

/* ---------- Cleanup ---------- */

static void cleanup(void) {
    if (g_backend == BACKEND_LIBFT4222) {
        if (g_device) {
            pFT4222_UnInitialize(g_device);
            pFT_Close(g_device);
            g_device = NULL;
        }
    }
#ifndef _WIN32
    else if (g_backend == BACKEND_LIBUSB) {
        lusb_close_device();
    }
#endif
    close_lib(g_ft4222_lib);  g_ft4222_lib = NULL;
    close_lib(g_ftd2xx_lib);  g_ftd2xx_lib = NULL;
}

#ifndef _WIN32
static void sig_handler(int sig) {
    (void)sig;
    g_running = 0;
    if (++g_sig_count > 1)
        _exit(0);
}
#endif

/* ---------- Library loading ---------- */

static int load_libft4222(int emit_error) {
#ifdef _WIN32
    /*
     * Windows: ftd2xx.dll holds FT_ functions; LibFT4222-64.dll holds FT4222_.
     * Add %APPDATA%\RigControl Web (Electron's userData directory) to the DLL
     * search path so the DLLs survive app upgrades (the install directory is
     * wiped by the NSIS installer on each update).
     * The exe directory is searched by default, so existing installs still work.
     */
    {
        char appdata_dir[MAX_PATH];
        DWORD len = GetEnvironmentVariableA("APPDATA", appdata_dir, MAX_PATH);
        if (len > 0 && len < MAX_PATH) {
            char dll_dir[MAX_PATH];
            snprintf(dll_dir, MAX_PATH, "%s\\RigControl Web", appdata_dir);
            SetDllDirectoryA(dll_dir);
        }
    }
    g_ftd2xx_lib = open_lib("ftd2xx");
    if (!g_ftd2xx_lib) {
        if (emit_error)
            fprintf(stdout, "OPEN_ERROR: ftd2xx.dll not found — copy it to %%APPDATA%%\\RigControl Web\\\n");
        return 0;
    }
    g_ft4222_lib = open_lib("LibFT4222-64");
    if (!g_ft4222_lib) {
        g_ft4222_lib = open_lib("LibFT4222");
        if (!g_ft4222_lib) {
            if (emit_error)
                fprintf(stdout, "OPEN_ERROR: LibFT4222.dll not found — copy it to %%APPDATA%%\\RigControl Web\\\n");
            return 0;
        }
    }
    pFT_OpenEx          = (FT_OpenEx_fn)           get_sym(g_ftd2xx_lib, "FT_OpenEx");
    pFT_Close           = (FT_Close_fn)            get_sym(g_ftd2xx_lib, "FT_Close");
    pFT_SetTimeouts     = (FT_SetTimeouts_fn)      get_sym(g_ftd2xx_lib, "FT_SetTimeouts");
    pFT_SetLatencyTimer = (FT_SetLatencyTimer_fn)  get_sym(g_ftd2xx_lib, "FT_SetLatencyTimer");
    pFT_Purge           = (FT_Purge_fn)            get_sym(g_ftd2xx_lib, "FT_Purge");
    pFT4222_UnInitialize   = (FT4222_UnInitialize_fn)   get_sym(g_ft4222_lib, "FT4222_UnInitialize");
    pFT4222_SPIMaster_Init = (FT4222_SPIMaster_Init_fn) get_sym(g_ft4222_lib, "FT4222_SPIMaster_Init");
    pFT4222_SingleRead     = (FT4222_SPIMaster_SingleRead_fn) get_sym(g_ft4222_lib, "FT4222_SPIMaster_SingleRead");
    pFT4222_SetClock       = (FT4222_SetClock_fn)       get_sym(g_ft4222_lib, "FT4222_SetClock");
#else
    /* Linux/macOS: libft4222 bundles both FTD2XX and FT4222 symbols */
    g_ft4222_lib = open_lib("libft4222.so.1.4.4.44");
    if (!g_ft4222_lib) g_ft4222_lib = open_lib("libft4222.so");
    if (!g_ft4222_lib) g_ft4222_lib = open_lib("libft4222.dylib");
    if (!g_ft4222_lib) g_ft4222_lib = open_lib("libft4222");
    if (!g_ft4222_lib) {
        if (emit_error) {
            fprintf(stdout,
                "OPEN_ERROR: libft4222 not found — install libusb-1.0 or libft4222 "
                "(error: %s)\n", lib_error());
        }
        return 0;
    }
    pFT_OpenEx          = (FT_OpenEx_fn)           get_sym(g_ft4222_lib, "FT_OpenEx");
    pFT_Close           = (FT_Close_fn)            get_sym(g_ft4222_lib, "FT_Close");
    pFT_SetTimeouts     = (FT_SetTimeouts_fn)      get_sym(g_ft4222_lib, "FT_SetTimeouts");
    pFT_SetLatencyTimer = (FT_SetLatencyTimer_fn)  get_sym(g_ft4222_lib, "FT_SetLatencyTimer");
    pFT_Purge           = (FT_Purge_fn)            get_sym(g_ft4222_lib, "FT_Purge");
    pFT4222_UnInitialize   = (FT4222_UnInitialize_fn)   get_sym(g_ft4222_lib, "FT4222_UnInitialize");
    pFT4222_SPIMaster_Init = (FT4222_SPIMaster_Init_fn) get_sym(g_ft4222_lib, "FT4222_SPIMaster_Init");
    pFT4222_SingleRead     = (FT4222_SPIMaster_SingleRead_fn) get_sym(g_ft4222_lib, "FT4222_SPIMaster_SingleRead");
    pFT4222_SetClock       = (FT4222_SetClock_fn)       get_sym(g_ft4222_lib, "FT4222_SetClock");
#endif

    if (!pFT_OpenEx || !pFT_Close || !pFT_SetTimeouts || !pFT_SetLatencyTimer ||
        !pFT_Purge || !pFT4222_UnInitialize || !pFT4222_SPIMaster_Init ||
        !pFT4222_SingleRead || !pFT4222_SetClock) {
        if (emit_error)
            fprintf(stdout, "OPEN_ERROR: failed to resolve required symbols from libft4222\n");
        return 0;
    }
    g_backend = BACKEND_LIBFT4222;
    return 1;
}

static int load_libraries(void) {
#ifndef _WIN32
    const char *forced = getenv("FT4222_BACKEND");
    int want_libusb    = (!forced || strcmp(forced, "libft4222") != 0);
    int allow_fallback = (!forced || strcmp(forced, "libusb") != 0);

    if (!want_libusb) {
        if (load_libft4222(1)) {
            fprintf(stderr, "[FT4222] Using libft4222 backend\n");
            return 1;
        }
        return 0;
    }

    if (lusb_library_available()) {
        g_backend = BACKEND_LIBUSB;
        fprintf(stderr, "[FT4222] Using native libusb-1.0 backend\n");
        return 1;
    }
    if (!allow_fallback) {
        fprintf(stdout,
                "OPEN_ERROR: libusb-1.0 not found (FT4222_BACKEND=libusb) — "
                "install libusb-1.0 (e.g. libusb / libusb-1.0-0 / libusb1)\n");
        return 0;
    }

    if (load_libft4222(0)) {
        fprintf(stderr, "[FT4222] Using libft4222 backend\n");
        return 1;
    }

    fprintf(stdout,
            "OPEN_ERROR: Neither libusb-1.0 nor libft4222 could be loaded — "
            "install libusb-1.0 (e.g. libusb / libusb-1.0-0 / libusb1)\n");
    return 0;
#else
    return load_libft4222(1);
#endif
}

/* ---------- Unified SPI read helper ---------- */

static FT_STATUS spi_single_read(uint8_t *buf, uint16_t len, uint16_t *got) {
#ifndef _WIN32
    if (g_backend == BACKEND_LIBUSB)
        return lusb_spi_single_read(buf, len, got);
#endif
    return pFT4222_SingleRead(g_device, buf, len, got, 0);
}

/* ---------- Device setup ---------- */

static int setup_device(void) {
    if (!g_running)
        return 0;
#ifndef _WIN32
    if (g_backend == BACKEND_LIBUSB) {
        if (g_lusb_dev) {
            lusb_close_device();
            sleep(LUSB_REOPEN_GAP_S);   /* usleep() is only defined below 1 s */
        }
        if (!g_running)
            return 0;
        return lusb_open_device();
    }
#endif

    if (g_device) {
        pFT4222_UnInitialize(g_device);
        pFT_Close(g_device);
        g_device = NULL;
        /* Hold CS deasserted long enough (> one frame period: 4096 bytes at 937.5 kHz ≈ 35 ms)
         * for the DSP's SPI state machine to reset its frame byte counter. */
#ifdef _WIN32
        Sleep(250);
#else
        usleep(250000);
#endif
    }

    if (!g_running)
        return 0;

    FT_STATUS st = pFT_OpenEx((void *)"FT4222 A", FT_OPEN_BY_DESCRIPTION, &g_device);
    if (st != FT_OK) {
        fprintf(stdout,
#ifdef _WIN32
            "OPEN_ERROR: FT4222 device not found (status %u) — "
            "check that the FT-710 is connected via USB and using the FTDI D2XX driver\n",
#elif defined(__APPLE__)
            "OPEN_ERROR: FT4222 device not found (status %u) — "
            "check that the FT-710 is connected via USB and check System Settings > "
            "Privacy & Security for blocked USB access\n",
#else
            "OPEN_ERROR: FT4222 device not found (status %u) — "
            "check udev rules and that the FT-710 is connected via USB\n",
#endif
            (unsigned)st);
        g_device = NULL;
        return 0;
    }

    st = pFT_SetTimeouts(g_device, 100, 100);
    if (st != FT_OK) {
        fprintf(stdout, "OPEN_ERROR: FT_SetTimeouts failed (status %u)\n", (unsigned)st);
        goto fail;
    }

    st = pFT_SetLatencyTimer(g_device, 2);
    if (st != FT_OK) {
        fprintf(stdout, "OPEN_ERROR: FT_SetLatencyTimer failed (status %u)\n", (unsigned)st);
        goto fail;
    }

    st = pFT4222_SPIMaster_Init(g_device, SPI_IO_SINGLE, CLK_DIV_64,
                                CLK_IDLE_HIGH, CLK_LEADING, 0x01);
    if (st != FT4222_OK) {
        fprintf(stdout, "OPEN_ERROR: FT4222_SPIMaster_Init failed (status %u)\n", (unsigned)st);
        goto fail;
    }

    st = pFT4222_SetClock(g_device, SYS_CLK_60);
    if (st != FT4222_OK) {
        fprintf(stdout, "OPEN_ERROR: FT4222_SetClock failed (status %u)\n", (unsigned)st);
        goto fail;
    }

    /* Flush stale data from USB receive/transmit buffers.  On Windows the
     * D2XX driver retains old SPI data across close/reopen cycles; without
     * this the first reads after re-init return zeros and resync scans
     * through tens of thousands of empty bytes before giving up. */
    pFT_Purge(g_device, FT_PURGE_RX | FT_PURGE_TX);

    return 1;

fail:
    pFT4222_UnInitialize(g_device);
    pFT_Close(g_device);
    g_device = NULL;
    return 0;
}

/* ---------- Frame resync ---------- */

/*
 * Scans the SPI byte stream in FRAME_SIZE chunks (not byte-at-a-time) for the
 * sync pattern FF 01 EE 01, then reads a full frame and verifies sync at
 * SYNC_OFFSET plus metadata sanity (span_idx 0-9, center 1-60 MHz).  Chunk
 * reads are critical on Windows where each USB round-trip has ~0.1-1 ms
 * overhead; byte-at-a-time scanning took 10-15 s per attempt.
 *
 * Returns:
 *   1  — g_frame holds a verified, metadata-valid frame
 *   0  — scan limit exhausted without confirming alignment
 *  -1  — SPI read error mid-scan
 */
static int resync_frame(int *resync_count) {
    uint8_t buf[FRAME_SIZE + 3];  /* +3 for cross-chunk overlap */
    int carry = 0;                /* bytes carried over from previous chunk */
    int scanned = 0;
    int candidates_found  = 0;
    int sync_confirmed    = 0;
    int metadata_rejected = 0;
    const int max_scan = FRAME_SIZE * 40;

    while (scanned < max_scan && g_running) {
        uint16_t got = 0;
        FT_STATUS st = spi_single_read(buf + carry, FRAME_SIZE, &got);
        if (st != FT_OK || got == 0) {
            fprintf(stderr,
                    "[FT4222] Resync read error (status=%u got=%u) after %d bytes "
                    "(candidates=%d sync_confirmed=%d metadata_rejected=%d)\n",
                    (unsigned)st, (unsigned)got, scanned,
                    candidates_found, sync_confirmed, metadata_rejected);
            return -1;
        }
        if (got > FRAME_SIZE)
            got = FRAME_SIZE;
        scanned += (int)got;

        int total = carry + (int)got;
        int hit = 0;

        for (int i = 0; i <= total - 4; i++) {
            if (memcmp(buf + i, SYNC_BYTES, 4) != 0)
                continue;

            candidates_found++;

            /* Bytes after sync still in buf */
            int have = total - (i + 4);
            if (have > FRAME_SIZE) have = FRAME_SIZE;
            if (have > 0)
                memcpy(g_frame, buf + i + 4, have);

            int need = FRAME_SIZE - have;
            if (need > 0) {
                if (!g_running)
                    return 0;
                uint16_t rr = 0;
                st = spi_single_read(g_frame + have, (uint16_t)need, &rr);
                if (st != FT_OK || rr != (uint16_t)need) {
                    fprintf(stderr,
                            "[FT4222] Resync verify-read error (status=%u got=%u) "
                            "after %d bytes (candidates=%d sync_confirmed=%d "
                            "metadata_rejected=%d)\n",
                            (unsigned)st, (unsigned)rr, scanned,
                            candidates_found, sync_confirmed, metadata_rejected);
                    return -1;
                }
                scanned += need;
            }

            if (memcmp(g_frame + SYNC_OFFSET, SYNC_BYTES, 4) != 0) {
                fprintf(stderr,
                        "[FT4222] False sync candidate: bytes[4088..4095]="
                        "%02X %02X %02X %02X  %02X %02X %02X %02X; continuing scan\n",
                        g_frame[4088], g_frame[4089], g_frame[4090], g_frame[4091],
                        g_frame[4092], g_frame[4093], g_frame[4094], g_frame[4095]);
                hit = 1; carry = 0;
                break;
            }

            sync_confirmed++;
            uint8_t raw_span_idx = g_frame[DATA_OFFSET + 32];
            uint32_t chz = ((uint32_t)g_frame[DATA_OFFSET + 132] << 24) |
                           ((uint32_t)g_frame[DATA_OFFSET + 133] << 16) |
                           ((uint32_t)g_frame[DATA_OFFSET + 134] << 8)  |
                            (uint32_t)g_frame[DATA_OFFSET + 135];
            if (raw_span_idx > 9 || chz < 1000000 || chz > 60000000) {
                metadata_rejected++;
                fprintf(stderr,
                        "[FT4222] False alignment: span_idx=%u center=%lu Hz; "
                        "continuing scan\n",
                        (unsigned)raw_span_idx, (unsigned long)chz);
                hit = 1; carry = 0;
                break;
            }

            (*resync_count)++;
            fprintf(stderr,
                    "[FT4222] Resync #%d: alignment confirmed after %d bytes "
                    "(candidates=%d sync_confirmed=%d metadata_rejected=%d)\n",
                    *resync_count, scanned,
                    candidates_found, sync_confirmed, metadata_rejected);
            return 1;
        }

        if (!hit) {
            /* Keep last 3 bytes for cross-chunk boundary matching */
            if (total >= 3) {
                memmove(buf, buf + total - 3, 3);
                carry = 3;
            } else {
                carry = 0;
            }
        }
    }

    fprintf(stderr,
            "[FT4222] Resync failed: scanned=%d candidates=%d "
            "sync_confirmed=%d metadata_rejected=%d\n",
            scanned, candidates_found, sync_confirmed, metadata_rejected);
    return 0;
}

/* ---------- Main ---------- */

#ifndef FT4222_SCOPE_READER_UNIT_TEST
int main(void) {
#ifndef _WIN32
    signal(SIGTERM, sig_handler);
    signal(SIGINT,  sig_handler);
    signal(SIGHUP,  sig_handler);
    /* Ignore SIGPIPE: when the parent dies, writes to the closed stdout/stderr
     * must fail with EPIPE rather than raise signals. Otherwise the second
     * SIGPIPE (from logging the first) hits sig_handler's _exit(0) path and
     * cleanup() never releases the USB device. The fflush(stdout) check at
     * the end of the frame loop notices the closed pipe and exits cleanly. */
    signal(SIGPIPE, SIG_IGN);
#endif

    if (!load_libraries()) {
        fflush(stdout);
        return 1;
    }

    if (!setup_device()) {
        fflush(stdout);
        cleanup();
        return 1;
    }

    fprintf(stdout, "OPEN_OK\n");
    fflush(stdout);

    int sync_fails = 0;
    int reinit_count = 0;
    int resync_count = 0;
    int frame_ready = 0;          /* 1 if g_frame already holds a verified frame from resync */
    int log_next_frame_bytes = 1; /* log bytes[4088..4095] of the first frame after (re-)init */
    int stdout_closed = 0;        /* fflush(stdout) failed: parent has gone away */

    while (g_running) {
        if (!frame_ready) {
            uint16_t bytes_read = 0;
            FT_STATUS st = spi_single_read(g_frame, FRAME_SIZE, &bytes_read);

            if (!g_running)
                break;

            if (st != FT_OK || bytes_read != FRAME_SIZE) {
                if (++sync_fails >= 5) {
                    reinit_count++;
                    fprintf(stderr, "[FT4222] Re-initializing after repeated read failures"
                                    " (status=%u bytes=%u attempt=%d)\n",
                            (unsigned)st, (unsigned)bytes_read, reinit_count);
                    if (!setup_device()) {
                        if (g_running)
                            fprintf(stderr, "[FT4222] Re-init #%d failed, exiting\n", reinit_count);
                        break;
                    }
                    fprintf(stderr, "[FT4222] Re-init #%d succeeded; scanning for alignment\n", reinit_count);
                    sync_fails = 0;
                    int rsync_ret = resync_frame(&resync_count);
                    if (!g_running)
                        break;
                    if (rsync_ret == 1) {
                        frame_ready = 1;
                        log_next_frame_bytes = 1;
                    } else if (rsync_ret == -1) {
                        fprintf(stderr, "[FT4222] Read error during post-init resync, exiting\n");
                        g_running = 0;
                    }
                }
                continue;
            }
        }
        frame_ready = 0;

        /* One-shot: log the raw bytes around the sync position after every (re-)init */
        if (log_next_frame_bytes) {
            fprintf(stderr,
                    "[FT4222] First frame after init — bytes[4088..4095]: "
                    "%02X %02X %02X %02X  %02X %02X %02X %02X\n",
                    g_frame[4088], g_frame[4089], g_frame[4090], g_frame[4091],
                    g_frame[4092], g_frame[4093], g_frame[4094], g_frame[4095]);
            log_next_frame_bytes = 0;
        }

        /* Validate sync bytes at end of frame */
        if (memcmp(g_frame + SYNC_OFFSET, SYNC_BYTES, 4) != 0) {
            if (++sync_fails >= 5) {
                fprintf(stderr, "[FT4222] Sync lost; scanning for frame boundary\n");
                int rsync_ret = resync_frame(&resync_count);
                if (!g_running)
                    break;
                if (rsync_ret == 1) {
                    frame_ready = 1;  /* g_frame verified; process it next iteration */
                } else {
                    reinit_count++;
                    const char *reason = (rsync_ret == -1) ? "read error" : "scan limit exceeded";
                    fprintf(stderr, "[FT4222] Resync failed (%s); re-initializing (attempt=%d)\n",
                            reason, reinit_count);
                    if (!setup_device()) {
                        if (g_running)
                            fprintf(stderr, "[FT4222] Re-init #%d failed, exiting\n", reinit_count);
                        break;
                    }
                    fprintf(stderr, "[FT4222] Re-init #%d succeeded; scanning for alignment\n", reinit_count);
                    int rsync2 = resync_frame(&resync_count);
                    if (!g_running)
                        break;
                    if (rsync2 == 1) {
                        frame_ready = 1;
                        log_next_frame_bytes = 1;
                    } else if (rsync2 == -1) {
                        fprintf(stderr, "[FT4222] Read error during post-init resync, exiting\n");
                        g_running = 0;
                    }
                }
                sync_fails = 0;
            }
            continue;
        }
        sync_fails = 0;

        /* Parse metadata from data[150] section */
        uint8_t span_idx     = g_frame[DATA_OFFSET + 32];
        uint8_t mode_variant = g_frame[DATA_OFFSET + 52];

        if (span_idx > 9) span_idx = 5;  /* default 50 kHz if out of range */

        uint32_t center_hz =
            ((uint32_t)g_frame[DATA_OFFSET + 132] << 24) |
            ((uint32_t)g_frame[DATA_OFFSET + 133] << 16) |
            ((uint32_t)g_frame[DATA_OFFSET + 134] << 8)  |
             (uint32_t)g_frame[DATA_OFFSET + 135];

        uint32_t fixed_start_hz =
            ((uint32_t)g_frame[DATA_OFFSET + 144] << 24) |
            ((uint32_t)g_frame[DATA_OFFSET + 145] << 16) |
            ((uint32_t)g_frame[DATA_OFFSET + 146] << 8)  |
             (uint32_t)g_frame[DATA_OFFSET + 147];

        uint32_t span_hz = SPAN_TABLE[span_idx];
        uint32_t low_hz, high_hz;

        if (mode_variant == 2) {   /* fixed mode: start freq + span */
            low_hz  = fixed_start_hz;
            high_hz = fixed_start_hz + span_hz;
        } else {                   /* center or cursor: VFO ± span/2 */
            low_hz  = (center_hz > span_hz / 2) ? center_hz - span_hz / 2 : 0;
            high_hz = center_hz + span_hz / 2;
        }

        /* Emit NDJSON: wf1 bytes are bitwise-inverted by the radio hardware;
         * ~byte gives the display-correct amplitude (higher = stronger signal). */
        fprintf(stdout,
            "{\"spanHz\":%lu,\"modeVariant\":%u,"
            "\"centerHz\":%lu,\"lowHz\":%lu,\"highHz\":%lu,\"wf1\":\"",
            (unsigned long)span_hz, (unsigned)mode_variant,
            (unsigned long)center_hz,
            (unsigned long)low_hz, (unsigned long)high_hz);

        for (int i = 0; i < WF1_LENGTH; i++) {
            /* Bin 0 is the DC component and carries LO leakage / mixer DC offset
             * artifacts that the radio's own display suppresses. Substitute bin 1. */
            int src = (i == 0) ? 1 : i;
            fprintf(stdout, "%02x", (uint8_t)~g_frame[WF1_OFFSET + src]);
        }

        fprintf(stdout, "\"}\n");
        if (fflush(stdout) != 0 || ferror(stdout)) {
            stdout_closed = 1;
            break;  /* parent is gone, fall through to cleanup() */
        }
    }

    if (stdout_closed) {
        fprintf(stderr, "[FT4222] stdout closed (parent exited), shutting down\n");
    }
    else if (g_sig_count > 0) {
        fprintf(stderr, "[FT4222] Signal received, shutting down\n");
    }
    else {
        fprintf(stderr, "[FT4222] Exiting: re-init #%d failed, giving up\n", reinit_count);
    }
    fflush(stderr);
    cleanup();
    return 0;
}
#endif /* !FT4222_SCOPE_READER_UNIT_TEST */
