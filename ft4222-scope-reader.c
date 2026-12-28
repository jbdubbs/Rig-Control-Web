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
 * Native libusb-1.0 FT4222H SPI Master backend (Linux / macOS)
 *
 * Loads libusb-1.0 via dlopen so no build-time libusb headers are required.
 * Struct layouts below match the frozen libusb-1.0 (SONAME 0) C ABI.
 * ========================================================================== */

#ifndef _WIN32

#define FT4222_USB_VID                 0x0403
#define FT4222_USB_PID                 0x601C

/* Standard USB / libusb-1.0 constants */
#define LUSB_ENDPOINT_IN               0x80
#define LUSB_ENDPOINT_OUT              0x00
#define LUSB_REQUEST_TYPE_VENDOR       0x40
#define LUSB_TRANSFER_TYPE_BULK        2

#define LUSB_SUCCESS                   0
#define LUSB_ERROR_ACCESS             -3
#define LUSB_ERROR_NO_DEVICE          -4
#define LUSB_ERROR_NOT_FOUND          -5
#define LUSB_ERROR_BUSY               -6
#define LUSB_ERROR_TIMEOUT            -7
#define LUSB_ERROR_INTERRUPTED       -10
#define LUSB_ERROR_NOT_SUPPORTED     -12

#define LUSB_TRANSFER_COMPLETED        0
#define LUSB_TRANSFER_ERROR            1
#define LUSB_TRANSFER_TIMED_OUT        2
#define LUSB_TRANSFER_CANCELLED        3
#define LUSB_TRANSFER_STALL            4
#define LUSB_TRANSFER_NO_DEVICE        5
#define LUSB_TRANSFER_OVERFLOW         6

/* FT4222H vendor control requests (clean-room USB protocol specification) */
#define FT4222_REQ_RESET               0x00
#define FT4222_REQ_SET_LATENCY_TIMER   0x09
#define FT4222_REQ_INFO                0x20
#define FT4222_REQ_CONFIG              0x21

#define FT4222_VAL_RESET_SIO           0x0000
#define FT4222_VAL_FLUSH_RX            0x0001
#define FT4222_VAL_FLUSH_TX            0x0002

#define FT4222_INFO_VERSION            0x0000
#define FT4222_INFO_CONFIG             0x0001

#define FT4222_CMD_SET_CLOCK           0x04
#define FT4222_CMD_SET_MODE            0x05
#define FT4222_CMD_SPI_IO_LINES        0x42
#define FT4222_CMD_SPI_CS_ACTIVE       0x43
#define FT4222_CMD_SPI_CLK_DIV         0x44
#define FT4222_CMD_SPI_CLK_IDLE        0x45
#define FT4222_CMD_SPI_CAPTURE         0x46
#define FT4222_CMD_SPI_CS_MASK         0x48
#define FT4222_CMD_SPI_RESET_XACT      0x49
#define FT4222_CMD_SPI_RESET           0x4A

#define FT4222_MODE_NONE               0
#define FT4222_MODE_SPI_MASTER         3
#define FT4222_CS_ACTIVE_LOW           0
#define FT4222_MODEM_STATUS_BYTES      2

#define LUSB_CTRL_TIMEOUT_MS           1000
#define LUSB_SPI_TIMEOUT_MS            1500
#define LUSB_NUM_IN_XFERS              4
#define LUSB_IN_PKTS_PER_XFER          4

typedef struct lusb_context       lusb_context;
typedef struct lusb_device        lusb_device;
typedef struct lusb_device_handle lusb_device_handle;
struct lusb_transfer;

typedef void (*lusb_transfer_cb_fn)(struct lusb_transfer *transfer);

struct lusb_device_descriptor {
    uint8_t  bLength;
    uint8_t  bDescriptorType;
    uint16_t bcdUSB;
    uint8_t  bDeviceClass;
    uint8_t  bDeviceSubClass;
    uint8_t  bDeviceProtocol;
    uint8_t  bMaxPacketSize0;
    uint16_t idVendor;
    uint16_t idProduct;
    uint16_t bcdDevice;
    uint8_t  iManufacturer;
    uint8_t  iProduct;
    uint8_t  iSerialNumber;
    uint8_t  bNumConfigurations;
};

struct lusb_endpoint_descriptor {
    uint8_t  bLength;
    uint8_t  bDescriptorType;
    uint8_t  bEndpointAddress;
    uint8_t  bmAttributes;
    uint16_t wMaxPacketSize;
    uint8_t  bInterval;
    uint8_t  bRefresh;
    uint8_t  bSynchAddress;
    const unsigned char *extra;
    int      extra_length;
};

struct lusb_interface_descriptor {
    uint8_t  bLength;
    uint8_t  bDescriptorType;
    uint8_t  bInterfaceNumber;
    uint8_t  bAlternateSetting;
    uint8_t  bNumEndpoints;
    uint8_t  bInterfaceClass;
    uint8_t  bInterfaceSubClass;
    uint8_t  bInterfaceProtocol;
    uint8_t  iInterface;
    const struct lusb_endpoint_descriptor *endpoint;
    const unsigned char *extra;
    int      extra_length;
};

struct lusb_interface {
    const struct lusb_interface_descriptor *altsetting;
    int num_altsetting;
};

struct lusb_config_descriptor {
    uint8_t  bLength;
    uint8_t  bDescriptorType;
    uint16_t wTotalLength;
    uint8_t  bNumInterfaces;
    uint8_t  bConfigurationValue;
    uint8_t  iConfiguration;
    uint8_t  bmAttributes;
    uint8_t  MaxPower;
    const struct lusb_interface *interface;
    const unsigned char *extra;
    int      extra_length;
};

struct lusb_iso_packet_descriptor {
    unsigned int length;
    unsigned int actual_length;
    int          status;
};

struct lusb_transfer {
    lusb_device_handle *dev_handle;
    uint8_t             flags;
    unsigned char       endpoint;
    unsigned char       type;
    unsigned int        timeout;
    int                 status;
    int                 length;
    int                 actual_length;
    lusb_transfer_cb_fn callback;
    void               *user_data;
    unsigned char      *buffer;
    int                 num_iso_packets;
    struct lusb_iso_packet_descriptor iso_packet_desc[];
};

typedef int     (*lusb_init_fn)(lusb_context **);
typedef void    (*lusb_exit_fn)(lusb_context *);
typedef ssize_t (*lusb_get_device_list_fn)(lusb_context *, lusb_device ***);
typedef void    (*lusb_free_device_list_fn)(lusb_device **, int);
typedef int     (*lusb_get_device_descriptor_fn)(lusb_device *, struct lusb_device_descriptor *);
typedef int     (*lusb_get_active_config_descriptor_fn)(lusb_device *, struct lusb_config_descriptor **);
typedef void    (*lusb_free_config_descriptor_fn)(struct lusb_config_descriptor *);
typedef int     (*lusb_open_fn)(lusb_device *, lusb_device_handle **);
typedef void    (*lusb_close_fn)(lusb_device_handle *);
typedef int     (*lusb_set_auto_detach_kernel_driver_fn)(lusb_device_handle *, int);
typedef int     (*lusb_claim_interface_fn)(lusb_device_handle *, int);
typedef int     (*lusb_release_interface_fn)(lusb_device_handle *, int);
typedef int     (*lusb_control_transfer_fn)(lusb_device_handle *, uint8_t, uint8_t,
                                            uint16_t, uint16_t, unsigned char *,
                                            uint16_t, unsigned int);
typedef int     (*lusb_bulk_transfer_fn)(lusb_device_handle *, unsigned char,
                                         unsigned char *, int, int *, unsigned int);
typedef struct lusb_transfer *(*lusb_alloc_transfer_fn)(int);
typedef void    (*lusb_free_transfer_fn)(struct lusb_transfer *);
typedef int     (*lusb_submit_transfer_fn)(struct lusb_transfer *);
typedef int     (*lusb_cancel_transfer_fn)(struct lusb_transfer *);
typedef int     (*lusb_handle_events_timeout_completed_fn)(lusb_context *, struct timeval *, int *);
typedef const char *(*lusb_strerror_fn)(int);

static lib_handle_t                           g_lusb_lib = NULL;
static lusb_init_fn                           p_lusb_init = NULL;
static lusb_exit_fn                           p_lusb_exit = NULL;
static lusb_get_device_list_fn                p_lusb_get_device_list = NULL;
static lusb_free_device_list_fn               p_lusb_free_device_list = NULL;
static lusb_get_device_descriptor_fn          p_lusb_get_device_descriptor = NULL;
static lusb_get_active_config_descriptor_fn   p_lusb_get_active_config_descriptor = NULL;
static lusb_free_config_descriptor_fn         p_lusb_free_config_descriptor = NULL;
static lusb_open_fn                           p_lusb_open = NULL;
static lusb_close_fn                          p_lusb_close = NULL;
static lusb_set_auto_detach_kernel_driver_fn  p_lusb_set_auto_detach = NULL;
static lusb_claim_interface_fn                p_lusb_claim_interface = NULL;
static lusb_release_interface_fn              p_lusb_release_interface = NULL;
static lusb_control_transfer_fn               p_lusb_control_transfer = NULL;
static lusb_bulk_transfer_fn                  p_lusb_bulk_transfer = NULL;
static lusb_alloc_transfer_fn                 p_lusb_alloc_transfer = NULL;
static lusb_free_transfer_fn                  p_lusb_free_transfer = NULL;
static lusb_submit_transfer_fn                p_lusb_submit_transfer = NULL;
static lusb_cancel_transfer_fn                p_lusb_cancel_transfer = NULL;
static lusb_handle_events_timeout_completed_fn p_lusb_handle_events_timeout_completed = NULL;
static lusb_strerror_fn                       p_lusb_strerror = NULL;

typedef struct {
    uint8_t *dst;
    int      wanted;
    int      received;
    int      in_max_pkt;
    int      active_in;
    int      in_err;
    int      cancelling;
    int      out_in_flight;
    int      out_done;
    int      out_ok;
    uint8_t  in_in_flight[LUSB_NUM_IN_XFERS];
} lusb_spi_xfer_state_t;

typedef struct {
    lusb_spi_xfer_state_t *state;
    int                    slot;
} lusb_in_slot_ctx_t;

typedef struct {
    lusb_context         *ctx;
    lusb_device_handle   *handle;
    int                   iface_num;
    uint16_t              ctrl_index;
    uint8_t               num_ifaces;
    uint8_t               in_ep;
    uint8_t               out_ep;
    uint8_t               poisoned;
    int                   in_max_pkt;
    int                   in_buf_size;
    struct lusb_transfer *in_xfers[LUSB_NUM_IN_XFERS];
    uint8_t              *in_bufs[LUSB_NUM_IN_XFERS];
    struct lusb_transfer *out_xfer;
    uint8_t               out_dummy[FRAME_SIZE];
    lusb_spi_xfer_state_t xfer_state;
    lusb_in_slot_ctx_t    in_slot_ctxs[LUSB_NUM_IN_XFERS];
} lusb_ft4222_t;

static lusb_ft4222_t g_lusb = { 0 };

static uint64_t monotonic_ms(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0)
        return 0;
    return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)ts.tv_nsec / 1000000ULL;
}

/*
 * Strip the 2-byte FTDI modem status header at the start of every USB packet
 * (max_pkt-aligned chunk) inside a bulk IN transfer buffer, copying up to
 * remaining_cap SPI payload bytes into dst. Returns bytes copied.
 */
static int ft4222_strip_in_packets(const uint8_t *src, int src_len,
                                   int max_pkt, uint8_t *dst, int remaining_cap) {
    if (max_pkt <= FT4222_MODEM_STATUS_BYTES || src_len <= 0 || remaining_cap <= 0)
        return 0;

    int copied = 0;
    for (int off = 0; off < src_len && copied < remaining_cap; off += max_pkt) {
        int pkt_len = src_len - off;
        if (pkt_len > max_pkt)
            pkt_len = max_pkt;
        if (pkt_len <= FT4222_MODEM_STATUS_BYTES)
            continue; /* status-only keepalive packet */
        int payload = pkt_len - FT4222_MODEM_STATUS_BYTES;
        int take = remaining_cap - copied;
        if (payload < take)
            take = payload;
        memcpy(dst + copied, src + off + FT4222_MODEM_STATUS_BYTES, (size_t)take);
        copied += take;
    }
    return copied;
}

static const char *lusb_err_str(int err) {
    if (p_lusb_strerror)
        return p_lusb_strerror(err);
    return "libusb error";
}

static int lusb_load_library(void) {
    static const char *const candidates[] = {
#ifdef __APPLE__
        "libusb-1.0.0.dylib",
        "/opt/homebrew/lib/libusb-1.0.0.dylib",
        "/usr/local/lib/libusb-1.0.0.dylib",
        "libusb-1.0.dylib",
#else
        "libusb-1.0.so.0",
        "libusb-1.0.so",
#endif
        NULL
    };

    for (int i = 0; candidates[i] != NULL; i++) {
        g_lusb_lib = open_lib(candidates[i]);
        if (g_lusb_lib)
            break;
    }
    if (!g_lusb_lib)
        return 0;

    p_lusb_init                           = (lusb_init_fn)get_sym(g_lusb_lib, "libusb_init");
    p_lusb_exit                           = (lusb_exit_fn)get_sym(g_lusb_lib, "libusb_exit");
    p_lusb_get_device_list                = (lusb_get_device_list_fn)get_sym(g_lusb_lib, "libusb_get_device_list");
    p_lusb_free_device_list               = (lusb_free_device_list_fn)get_sym(g_lusb_lib, "libusb_free_device_list");
    p_lusb_get_device_descriptor          = (lusb_get_device_descriptor_fn)get_sym(g_lusb_lib, "libusb_get_device_descriptor");
    p_lusb_get_active_config_descriptor   = (lusb_get_active_config_descriptor_fn)get_sym(g_lusb_lib, "libusb_get_active_config_descriptor");
    p_lusb_free_config_descriptor         = (lusb_free_config_descriptor_fn)get_sym(g_lusb_lib, "libusb_free_config_descriptor");
    p_lusb_open                           = (lusb_open_fn)get_sym(g_lusb_lib, "libusb_open");
    p_lusb_close                          = (lusb_close_fn)get_sym(g_lusb_lib, "libusb_close");
    p_lusb_set_auto_detach                = (lusb_set_auto_detach_kernel_driver_fn)get_sym(g_lusb_lib, "libusb_set_auto_detach_kernel_driver");
    p_lusb_claim_interface                = (lusb_claim_interface_fn)get_sym(g_lusb_lib, "libusb_claim_interface");
    p_lusb_release_interface              = (lusb_release_interface_fn)get_sym(g_lusb_lib, "libusb_release_interface");
    p_lusb_control_transfer               = (lusb_control_transfer_fn)get_sym(g_lusb_lib, "libusb_control_transfer");
    p_lusb_bulk_transfer                  = (lusb_bulk_transfer_fn)get_sym(g_lusb_lib, "libusb_bulk_transfer");
    p_lusb_alloc_transfer                 = (lusb_alloc_transfer_fn)get_sym(g_lusb_lib, "libusb_alloc_transfer");
    p_lusb_free_transfer                  = (lusb_free_transfer_fn)get_sym(g_lusb_lib, "libusb_free_transfer");
    p_lusb_submit_transfer                = (lusb_submit_transfer_fn)get_sym(g_lusb_lib, "libusb_submit_transfer");
    p_lusb_cancel_transfer                = (lusb_cancel_transfer_fn)get_sym(g_lusb_lib, "libusb_cancel_transfer");
    p_lusb_handle_events_timeout_completed = (lusb_handle_events_timeout_completed_fn)get_sym(g_lusb_lib, "libusb_handle_events_timeout_completed");
    p_lusb_strerror                       = (lusb_strerror_fn)get_sym(g_lusb_lib, "libusb_strerror");

    if (!p_lusb_init || !p_lusb_exit || !p_lusb_get_device_list || !p_lusb_free_device_list ||
        !p_lusb_get_device_descriptor || !p_lusb_get_active_config_descriptor ||
        !p_lusb_free_config_descriptor || !p_lusb_open || !p_lusb_close ||
        !p_lusb_claim_interface || !p_lusb_release_interface || !p_lusb_control_transfer ||
        !p_lusb_alloc_transfer || !p_lusb_free_transfer || !p_lusb_submit_transfer ||
        !p_lusb_cancel_transfer || !p_lusb_handle_events_timeout_completed) {
        close_lib(g_lusb_lib);
        g_lusb_lib = NULL;
        return 0;
    }

    return 1;
}

static int lusb_vendor_out(uint8_t req, uint16_t val, uint16_t idx) {
    return p_lusb_control_transfer(g_lusb.handle,
                                   LUSB_REQUEST_TYPE_VENDOR | LUSB_ENDPOINT_OUT,
                                   req, val, idx, NULL, 0, LUSB_CTRL_TIMEOUT_MS);
}

static int lusb_vendor_in(uint8_t req, uint16_t val, uint16_t idx,
                          uint8_t *buf, uint16_t len) {
    return p_lusb_control_transfer(g_lusb.handle,
                                   LUSB_REQUEST_TYPE_VENDOR | LUSB_ENDPOINT_IN,
                                   req, val, idx, buf, len, LUSB_CTRL_TIMEOUT_MS);
}

static int lusb_ft4222_config(uint8_t cmd, uint8_t data) {
    return lusb_vendor_out(FT4222_REQ_CONFIG,
                           (uint16_t)(((uint16_t)data << 8) | cmd),
                           g_lusb.ctrl_index);
}

static void lusb_ft4222_flush(uint16_t idx) {
    for (int i = 0; i < 6; i++) {
        if (lusb_vendor_out(FT4222_REQ_RESET, FT4222_VAL_FLUSH_RX, idx) < 0)
            break;
    }
    (void)lusb_vendor_out(FT4222_REQ_RESET, FT4222_VAL_FLUSH_TX, idx);
}

static void lusb_free_transfers(void) {
    for (int i = 0; i < LUSB_NUM_IN_XFERS; i++) {
        if (g_lusb.xfer_state.in_in_flight[i])
            continue; /* never free an active libusb transfer or its buffer */
        if (g_lusb.in_xfers[i]) {
            p_lusb_free_transfer(g_lusb.in_xfers[i]);
            g_lusb.in_xfers[i] = NULL;
        }
        free(g_lusb.in_bufs[i]);
        g_lusb.in_bufs[i] = NULL;
    }
    if (g_lusb.out_xfer && !g_lusb.xfer_state.out_in_flight) {
        p_lusb_free_transfer(g_lusb.out_xfer);
        g_lusb.out_xfer = NULL;
    }
}

static void lusb_close_device(void) {
    if (g_lusb.poisoned) {
        /* Un-reaped transfers remain active in libusb; only free idle ones and
         * leave handle/context reclamation to OS process teardown. */
        lusb_free_transfers();
        return;
    }
    if (g_lusb.handle) {
        /* Deassert CS via zero-length bulk OUT packet (non-NULL buffer for
         * portability across USB stacks), then reset and uninit SPI */
        if (p_lusb_bulk_transfer && g_lusb.out_ep) {
            uint8_t zlp = 0;
            int xferred = 0;
            (void)p_lusb_bulk_transfer(g_lusb.handle, g_lusb.out_ep, &zlp, 0, &xferred, 100);
        }
        (void)lusb_ft4222_config(FT4222_CMD_SPI_RESET_XACT, 0);
        (void)lusb_ft4222_config(FT4222_CMD_SPI_RESET, 0);
        (void)lusb_ft4222_config(FT4222_CMD_SET_MODE, FT4222_MODE_NONE);
        lusb_ft4222_flush(g_lusb.ctrl_index);
        lusb_free_transfers();
        (void)p_lusb_release_interface(g_lusb.handle, g_lusb.iface_num);
        p_lusb_close(g_lusb.handle);
        g_lusb.handle = NULL;
    } else {
        lusb_free_transfers();
    }
}

static int lusb_open_and_init(void) {
    if (g_lusb.poisoned)
        return 0;
    if (!g_lusb.ctx) {
        int rc = p_lusb_init(&g_lusb.ctx);
        if (rc != LUSB_SUCCESS) {
            fprintf(stdout, "OPEN_ERROR: libusb_init failed (%d: %s)\n", rc, lusb_err_str(rc));
            return 0;
        }
    }

    lusb_device **devs = NULL;
    ssize_t cnt = p_lusb_get_device_list(g_lusb.ctx, &devs);
    if (cnt < 0) {
        fprintf(stdout, "OPEN_ERROR: libusb_get_device_list failed (%d: %s)\n",
                (int)cnt, lusb_err_str((int)cnt));
        return 0;
    }

    lusb_device *found = NULL;
    uint8_t num_ifaces = 0;
    uint8_t in_ep = 0, out_ep = 0;
    int in_max_pkt = 512;

    for (ssize_t i = 0; i < cnt; i++) {
        struct lusb_device_descriptor desc;
        if (p_lusb_get_device_descriptor(devs[i], &desc) != LUSB_SUCCESS)
            continue;
        if (desc.idVendor != FT4222_USB_VID || desc.idProduct != FT4222_USB_PID)
            continue;

        struct lusb_config_descriptor *cfg = NULL;
        if (p_lusb_get_active_config_descriptor(devs[i], &cfg) != LUSB_SUCCESS || !cfg)
            continue;

        if (cfg->bNumInterfaces > 0 && cfg->interface[0].num_altsetting > 0) {
            const struct lusb_interface_descriptor *alt = &cfg->interface[0].altsetting[0];
            uint8_t ep_in = 0, ep_out = 0;
            int max_pkt = 512;
            for (uint8_t e = 0; e < alt->bNumEndpoints; e++) {
                const struct lusb_endpoint_descriptor *ep = &alt->endpoint[e];
                if ((ep->bmAttributes & 0x03) != LUSB_TRANSFER_TYPE_BULK)
                    continue;
                if (ep->bEndpointAddress & LUSB_ENDPOINT_IN) {
                    if (!ep_in) {
                        ep_in = ep->bEndpointAddress;
                        max_pkt = ep->wMaxPacketSize & 0x07FF;
                    }
                } else {
                    if (!ep_out)
                        ep_out = ep->bEndpointAddress;
                }
            }
            if (ep_in && ep_out) {
                found = devs[i];
                num_ifaces = cfg->bNumInterfaces;
                in_ep = ep_in;
                out_ep = ep_out;
                in_max_pkt = (max_pkt >= 16) ? max_pkt : 512;
                p_lusb_free_config_descriptor(cfg);
                break;
            }
        }
        p_lusb_free_config_descriptor(cfg);
    }

    if (!found) {
        p_lusb_free_device_list(devs, 1);
        fprintf(stdout,
                "OPEN_ERROR: FT4222 device (0403:601c) not found — "
                "check that the FT-710 is powered on, connected via USB, "
                "and SCU-LAN10 is enabled\n");
        return 0;
    }

    int rc = p_lusb_open(found, &g_lusb.handle);
    p_lusb_free_device_list(devs, 1);
    if (rc != LUSB_SUCCESS) {
        if (rc == LUSB_ERROR_ACCESS) {
            fprintf(stdout,
                    "OPEN_ERROR: Permission denied opening FT4222 device (0403:601c) — "
                    "check udev rules (MODE=\"0660\", TAG+=\"uaccess\" or GROUP=\"dialout\") "
                    "and replug the USB cable\n");
        } else {
            fprintf(stdout, "OPEN_ERROR: Failed to open FT4222 USB device (%d: %s)\n",
                    rc, lusb_err_str(rc));
        }
        g_lusb.handle = NULL;
        return 0;
    }

    g_lusb.iface_num  = 0;
    g_lusb.num_ifaces = num_ifaces;
    g_lusb.ctrl_index = (num_ifaces == 1) ? 0 : 1;
    g_lusb.in_ep      = in_ep;
    g_lusb.out_ep     = out_ep;
    g_lusb.in_max_pkt = in_max_pkt;
    g_lusb.in_buf_size = in_max_pkt * LUSB_IN_PKTS_PER_XFER;

    if (p_lusb_set_auto_detach) {
        int drc = p_lusb_set_auto_detach(g_lusb.handle, 1);
        if (drc != LUSB_SUCCESS && drc != LUSB_ERROR_NOT_SUPPORTED) {
            fprintf(stderr, "[FT4222] libusb_set_auto_detach_kernel_driver warning: %d (%s)\n",
                    drc, lusb_err_str(drc));
        }
    }

    rc = p_lusb_claim_interface(g_lusb.handle, g_lusb.iface_num);
    if (rc != LUSB_SUCCESS) {
        if (rc == LUSB_ERROR_BUSY) {
            fprintf(stdout,
                    "OPEN_ERROR: FT4222 USB interface is busy — "
                    "check that no other application is using the FT-710 scope\n");
        } else {
            fprintf(stdout, "OPEN_ERROR: Failed to claim FT4222 USB interface (%d: %s)\n",
                    rc, lusb_err_str(rc));
        }
        p_lusb_close(g_lusb.handle);
        g_lusb.handle = NULL;
        return 0;
    }

    /* Reset SIO and flush FIFOs across interfaces */
    (void)lusb_vendor_out(FT4222_REQ_RESET, FT4222_VAL_RESET_SIO, 0);
    if (g_lusb.num_ifaces == 1) {
        lusb_ft4222_flush(0);
    } else {
        for (uint16_t idx = 1; idx <= g_lusb.num_ifaces; idx++)
            lusb_ft4222_flush(idx);
    }

    /* Diagnostic: log chip version and strap mode */
    {
        uint8_t ver[12] = { 0 };
        uint8_t cfg_info[13] = { 0 };
        int vrc = lusb_vendor_in(FT4222_REQ_INFO, FT4222_INFO_VERSION,
                                 g_lusb.ctrl_index, ver, sizeof(ver));
        int crc = lusb_vendor_in(FT4222_REQ_INFO, FT4222_INFO_CONFIG,
                                 g_lusb.ctrl_index, cfg_info, sizeof(cfg_info));
        if (vrc >= 4) {
            uint32_t chip_ver = ((uint32_t)ver[0] << 24) | ((uint32_t)ver[1] << 16) |
                                ((uint32_t)ver[2] << 8)  |  (uint32_t)ver[3];
            fprintf(stderr,
                    "[FT4222] libusb opened 0403:601c (chip=%08X mode=%u ifaces=%u "
                    "ctrl_idx=%u ep_in=0x%02X ep_out=0x%02X max_pkt=%d)\n",
                    (unsigned)chip_ver, (crc >= 1) ? (unsigned)cfg_info[0] : 255U,
                    (unsigned)g_lusb.num_ifaces, (unsigned)g_lusb.ctrl_index,
                    (unsigned)g_lusb.in_ep, (unsigned)g_lusb.out_ep, g_lusb.in_max_pkt);
        }
    }

    /* Latency timer = 2 ms (matches FT_SetLatencyTimer(h, 2)) */
    rc = lusb_vendor_out(FT4222_REQ_SET_LATENCY_TIMER, 2, g_lusb.ctrl_index);
    if (rc < 0) {
        fprintf(stdout, "OPEN_ERROR: Failed to set FT4222 latency timer (%d: %s)\n",
                rc, lusb_err_str(rc));
        goto fail;
    }

    /* Configure SPI Master: Single I/O, CLK_DIV_64 (937.5 kHz), CPOL=1, CPHA=0, CS0 active-low */
    static const struct { uint8_t cmd; uint8_t val; const char *name; } init_seq[] = {
        { FT4222_CMD_SPI_RESET_XACT, 0,                     "SPI_RESET_XACT" },
        { FT4222_CMD_SPI_RESET,      0,                     "SPI_RESET"      },
        { FT4222_CMD_SPI_IO_LINES,   SPI_IO_SINGLE,         "SPI_IO_LINES"   },
        { FT4222_CMD_SPI_CLK_DIV,    CLK_DIV_64,            "SPI_CLK_DIV"    },
        { FT4222_CMD_SPI_CLK_IDLE,   CLK_IDLE_HIGH,         "SPI_CLK_IDLE"   },
        { FT4222_CMD_SPI_CAPTURE,    CLK_LEADING,           "SPI_CAPTURE"    },
        { FT4222_CMD_SPI_CS_ACTIVE,  FT4222_CS_ACTIVE_LOW,  "SPI_CS_ACTIVE"  },
        { FT4222_CMD_SPI_CS_MASK,    0x01,                  "SPI_CS_MASK"    },
        { FT4222_CMD_SET_CLOCK,      SYS_CLK_60,            "SET_CLOCK"      },
        { FT4222_CMD_SET_MODE,       FT4222_MODE_SPI_MASTER,"SET_MODE"       }
    };
    for (size_t i = 0; i < sizeof(init_seq) / sizeof(init_seq[0]); i++) {
        rc = lusb_ft4222_config(init_seq[i].cmd, init_seq[i].val);
        if (rc < 0) {
            fprintf(stdout, "OPEN_ERROR: FT4222 %s failed (%d: %s)\n",
                    init_seq[i].name, rc, lusb_err_str(rc));
            goto fail;
        }
    }

    /* Flush stale FIFO data before first read */
    lusb_ft4222_flush(g_lusb.ctrl_index);

    /* Pre-allocate reusable async transfers and buffers */
    memset(g_lusb.out_dummy, 0xFF, sizeof(g_lusb.out_dummy));
    g_lusb.out_xfer = p_lusb_alloc_transfer(0);
    if (!g_lusb.out_xfer) {
        fprintf(stdout, "OPEN_ERROR: Out of memory allocating USB OUT transfer\n");
        goto fail;
    }
    for (int i = 0; i < LUSB_NUM_IN_XFERS; i++) {
        g_lusb.in_xfers[i] = p_lusb_alloc_transfer(0);
        g_lusb.in_bufs[i]  = (uint8_t *)malloc((size_t)g_lusb.in_buf_size);
        if (!g_lusb.in_xfers[i] || !g_lusb.in_bufs[i]) {
            fprintf(stdout, "OPEN_ERROR: Out of memory allocating USB IN transfers\n");
            goto fail;
        }
    }

    return 1;

fail:
    lusb_close_device();
    return 0;
}

static void lusb_out_cb(struct lusb_transfer *xfer) {
    lusb_spi_xfer_state_t *st = (lusb_spi_xfer_state_t *)xfer->user_data;
    st->out_in_flight = 0;
    st->out_done = 1;
    st->out_ok = (xfer->status == LUSB_TRANSFER_COMPLETED &&
                  xfer->actual_length == xfer->length);
    if (!st->out_ok && !st->in_err) {
        st->in_err = (xfer->status != LUSB_TRANSFER_COMPLETED)
                         ? xfer->status
                         : LUSB_TRANSFER_ERROR;
    }
}

static void lusb_in_cb(struct lusb_transfer *xfer) {
    lusb_in_slot_ctx_t *slot_ctx = (lusb_in_slot_ctx_t *)xfer->user_data;
    lusb_spi_xfer_state_t *st = slot_ctx->state;
    int slot = slot_ctx->slot;

    st->in_in_flight[slot] = 0;

    if (xfer->status == LUSB_TRANSFER_COMPLETED) {
        if (xfer->actual_length > 0 && st->received < st->wanted) {
            int n = ft4222_strip_in_packets(xfer->buffer, xfer->actual_length,
                                            st->in_max_pkt,
                                            st->dst + st->received,
                                            st->wanted - st->received);
            st->received += n;
        }
        if (!st->cancelling && !st->in_err && st->received < st->wanted) {
            int rc = p_lusb_submit_transfer(xfer);
            if (rc == LUSB_SUCCESS) {
                st->in_in_flight[slot] = 1;
                return;
            }
            st->in_err = rc;
        }
        st->active_in--;
        return;
    }

    if (xfer->status != LUSB_TRANSFER_CANCELLED) {
        if (!st->cancelling && st->received < st->wanted && !st->in_err)
            st->in_err = xfer->status;
    }
    st->active_in--;
}

static FT_STATUS lusb_spi_single_read(uint8_t *buf, uint16_t len, uint16_t *size_of_read) {
    *size_of_read = 0;
    lusb_spi_xfer_state_t *st = &g_lusb.xfer_state;
    if (!g_lusb.handle || g_lusb.poisoned || st->active_in != 0 || st->out_in_flight ||
        len == 0 || len > FRAME_SIZE)
        return 4;

    memset(st, 0, sizeof(*st));
    st->dst        = buf;
    st->wanted     = (int)len;
    st->in_max_pkt = g_lusb.in_max_pkt;

    /* Queue bulk IN transfers first so the RX FIFO never overflows */
    for (int i = 0; i < LUSB_NUM_IN_XFERS; i++) {
        g_lusb.in_slot_ctxs[i].state = st;
        g_lusb.in_slot_ctxs[i].slot  = i;

        struct lusb_transfer *t = g_lusb.in_xfers[i];
        t->dev_handle      = g_lusb.handle;
        t->flags           = 0;
        t->endpoint        = g_lusb.in_ep;
        t->type            = LUSB_TRANSFER_TYPE_BULK;
        t->timeout         = LUSB_SPI_TIMEOUT_MS;
        t->length          = g_lusb.in_buf_size;
        t->buffer          = g_lusb.in_bufs[i];
        t->callback        = lusb_in_cb;
        t->user_data       = &g_lusb.in_slot_ctxs[i];
        t->num_iso_packets = 0;

        int rc = p_lusb_submit_transfer(t);
        if (rc != LUSB_SUCCESS) {
            st->in_err = rc;
            break;
        }
        st->in_in_flight[i] = 1;
        st->active_in++;
    }

    /* Submit bulk OUT dummy bytes to clock SPI transfer */
    if (!st->in_err) {
        struct lusb_transfer *ot = g_lusb.out_xfer;
        ot->dev_handle      = g_lusb.handle;
        ot->flags           = 0;
        ot->endpoint        = g_lusb.out_ep;
        ot->type            = LUSB_TRANSFER_TYPE_BULK;
        ot->timeout         = LUSB_SPI_TIMEOUT_MS;
        ot->length          = (int)len;
        ot->buffer          = g_lusb.out_dummy;
        ot->callback        = lusb_out_cb;
        ot->user_data       = st;
        ot->num_iso_packets = 0;

        int rc = p_lusb_submit_transfer(ot);
        if (rc != LUSB_SUCCESS) {
            st->out_done = 1;
            st->out_ok   = 0;
            st->in_err   = rc;
        } else {
            st->out_in_flight = 1;
        }
    } else {
        st->out_done = 1;
    }

    /* Pump libusb events until OUT finished and all IN payload bytes arrived.
     * Let an in-flight 4096-byte transfer complete (~35 ms) rather than
     * cancelling Bulk OUT mid-frame on SIGTERM, which can leave the FT4222H
     * SPI engine desynchronized on the next open. */
    uint64_t deadline = monotonic_ms() + LUSB_SPI_TIMEOUT_MS;
    while (!st->in_err && (!st->out_done || st->received < st->wanted)) {
        if (monotonic_ms() >= deadline) {
            st->in_err = LUSB_ERROR_TIMEOUT;
            break;
        }
        struct timeval tv = { 0, 50000 };
        int rc = p_lusb_handle_events_timeout_completed(g_lusb.ctx, &tv, NULL);
        if (rc < 0 && rc != LUSB_ERROR_INTERRUPTED) {
            st->in_err = rc;
            break;
        }
    }

    /* Always cancel and reap every still-active transfer before returning */
    st->cancelling = 1;
    if (st->out_in_flight)
        (void)p_lusb_cancel_transfer(g_lusb.out_xfer);
    for (int i = 0; i < LUSB_NUM_IN_XFERS; i++) {
        if (st->in_in_flight[i])
            (void)p_lusb_cancel_transfer(g_lusb.in_xfers[i]);
    }

    uint64_t reap_deadline = monotonic_ms() + 1000;
    while ((st->active_in > 0 || st->out_in_flight) && monotonic_ms() < reap_deadline) {
        struct timeval tv = { 0, 50000 };
        int rc = p_lusb_handle_events_timeout_completed(g_lusb.ctx, &tv, NULL);
        if (rc < 0 && rc != LUSB_ERROR_INTERRUPTED)
            break;
    }

    if (st->active_in > 0 || st->out_in_flight) {
        /* Transfers could not be reaped safely; poison handle and exit so we
         * never resubmit or free active libusb transfers. */
        g_lusb.poisoned = 1;
        g_running = 0;
        fprintf(stderr,
                "[FT4222] Failed to reap active USB transfers (in=%d out=%d); shutting down\n",
                st->active_in, st->out_in_flight);
        return 4; /* FT4222_IO_ERROR */
    }

    *size_of_read = (uint16_t)st->received;
    if (st->out_ok && !st->in_err && st->received == st->wanted)
        return FT_OK;
    return 4; /* FT4222_IO_ERROR */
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
        if (g_lusb.ctx && !g_lusb.poisoned) {
            p_lusb_exit(g_lusb.ctx);
            g_lusb.ctx = NULL;
        }
    }
    if (!g_lusb.poisoned) {
        close_lib(g_lusb_lib);
        g_lusb_lib = NULL;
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

    if (lusb_load_library()) {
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
        if (g_lusb.handle) {
            lusb_close_device();
            /* Hold CS deasserted long enough (> one frame period: 4096 bytes at 937.5 kHz ≈ 35 ms)
             * for the DSP's SPI state machine to reset its frame byte counter. */
            usleep(250000);
        }
        if (!g_running)
            return 0;
        return lusb_open_and_init();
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
        if (fflush(stdout) != 0) {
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
#ifndef _WIN32
    else if (g_backend == BACKEND_LIBUSB && g_lusb.poisoned) {
        fprintf(stderr, "[FT4222] Exiting due to un-reaped USB transfers\n");
    }
#endif
    else {
        fprintf(stderr, "[FT4222] Exiting: re-init #%d failed, giving up\n", reinit_count);
    }
    fflush(stderr);
    cleanup();
    return 0;
}
#endif /* !FT4222_SCOPE_READER_UNIT_TEST */
