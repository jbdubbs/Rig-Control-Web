/*
 * ft4222-usb.c - FT4222H SPI master over libusb-1.0, for the Yaesu FT-710
 * spectrum scope. See ft4222-usb.h.
 *
 * Clean-room implementation. The protocol here comes only from
 * docs/ft4222-usb-protocol.md (referred to below as "spec") and the FTDI
 * capture it was written from (captures/ft4222/libft4222-20261228T115728Z.*,
 * not in the repository). The libusb ABI declarations below mirror the
 * public <libusb-1.0/libusb.h> (libusb 1.0.30), so that no libusb header or
 * library is needed at build time. docs/ft4222-cleanroom-log.md lists every
 * source and judgement call.
 *
 * Copyright 2026 RigControl Web contributors. SPDX-License-Identifier: Apache-2.0
 */
#if !defined(_WIN32) && !defined(__APPLE__)
#define _POSIX_C_SOURCE 200809L
#endif

#include "ft4222-usb.h"

#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

const char *ft4222u_strerror(int code)
{
    switch (code) {
    case FT4222U_OK:          return "ok";
    case FT4222U_ERR_NOLIB:   return "libusb-1.0 not available";
    case FT4222U_ERR_NODEV:   return "FT4222H (0403:601c) not found";
    case FT4222U_ERR_USB:     return "USB error";
    case FT4222U_ERR_TIMEOUT: return "timeout";
    case FT4222U_ERR_PROTO:   return "unexpected data from device";
    case FT4222U_ERR_NOMEM:   return "out of memory";
    case FT4222U_ERR_GONE:    return "device disconnected";
    case FT4222U_ERR_ARG:     return "invalid argument";
    default:                  return "unknown error";
    }
}

#if defined(_WIN32)

/* Windows: not supported by this module (the reader uses FTDI's libft4222). */
struct ft4222u { int unused; };

int ft4222u_open(struct ft4222u **out, char *err, size_t errlen)
{
    if (out) *out = NULL;
    if (err && errlen) snprintf(err, errlen, "libusb backend is not supported on Windows");
    return FT4222U_ERR_NOLIB;
}
int ft4222u_read_frame(struct ft4222u *d, uint8_t frame[FT4222U_FRAME_SIZE], int timeout_ms)
{
    (void)d; (void)frame; (void)timeout_ms;
    return FT4222U_ERR_NOLIB;
}
void ft4222u_close(struct ft4222u *d) { (void)d; }
const char *ft4222u_last_error(const struct ft4222u *d) { (void)d; return "not supported on Windows"; }
void ft4222u_get_stats(const struct ft4222u *d, struct ft4222u_stats *st)
{
    (void)d;
    if (st) memset(st, 0, sizeof *st);
}
size_t ft4222u_chip_info(const struct ft4222u *d, int which, uint8_t *buf, size_t len)
{
    (void)d; (void)which; (void)buf; (void)len;
    return 0;
}

#else /* POSIX */

#include <dlfcn.h>
#include <sys/time.h>
#include <time.h>

/* ------------------------------------------------------------------------ */
/* libusb-1.0 ABI, mirrored from the public libusb.h (no header needed).     */
/* ------------------------------------------------------------------------ */

#define LU_SUCCESS              0
#define LU_ERROR_ACCESS        -3
#define LU_ERROR_NO_DEVICE     -4
#define LU_ERROR_BUSY          -6
#define LU_ERROR_INTERRUPTED  -10

#define LU_TRANSFER_TYPE_BULK   2

#define LU_TRANSFER_COMPLETED   0
#define LU_TRANSFER_ERROR       1
#define LU_TRANSFER_TIMED_OUT   2
#define LU_TRANSFER_CANCELLED   3
#define LU_TRANSFER_STALL       4
#define LU_TRANSFER_NO_DEVICE   5
#define LU_TRANSFER_OVERFLOW    6

struct lu_device_descriptor {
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

struct lu_iso_packet_descriptor {
    unsigned int length;
    unsigned int actual_length;
    int status;               /* enum libusb_transfer_status */
};

struct lu_transfer;
typedef void (*lu_transfer_cb)(struct lu_transfer *t);

struct lu_transfer {
    void *dev_handle;
    uint8_t flags;
    unsigned char endpoint;
    unsigned char type;
    unsigned int timeout;
    int status;               /* enum libusb_transfer_status */
    int length;
    int actual_length;
    lu_transfer_cb callback;
    void *user_data;
    unsigned char *buffer;
    int num_iso_packets;
    struct lu_iso_packet_descriptor iso_packet_desc[];
};

struct lu_api {
    void *dl;
    int  (*init)(void **ctx);
    void (*exit)(void *ctx);
    long (*get_device_list)(void *ctx, void ***list);   /* ssize_t */
    void (*free_device_list)(void **list, int unref);
    int  (*get_device_descriptor)(void *dev, struct lu_device_descriptor *desc);
    int  (*open)(void *dev, void **handle);
    void (*close)(void *handle);
    void *(*get_device)(void *handle);
    int  (*get_max_packet_size)(void *dev, unsigned char endpoint);
    int  (*set_auto_detach_kernel_driver)(void *handle, int enable); /* optional */
    int  (*claim_interface)(void *handle, int iface);
    int  (*release_interface)(void *handle, int iface);
    int  (*control_transfer)(void *handle, uint8_t bmRequestType, uint8_t bRequest,
                             uint16_t wValue, uint16_t wIndex, unsigned char *data,
                             uint16_t wLength, unsigned int timeout);
    struct lu_transfer *(*alloc_transfer)(int iso_packets);
    void (*free_transfer)(struct lu_transfer *t);
    int  (*submit_transfer)(struct lu_transfer *t);
    int  (*cancel_transfer)(struct lu_transfer *t);
    int  (*handle_events_timeout_completed)(void *ctx, struct timeval *tv, int *completed);
    const char *(*error_name)(int code);
};

/* ------------------------------------------------------------------------ */
/* Protocol constants (spec sections 2-6).                                   */
/* ------------------------------------------------------------------------ */

#define EP_IN            0x81   /* spec 2: interface 0 bulk IN */
#define EP_OUT           0x02   /* spec 2: interface 0 bulk OUT */
#define IFACE            0      /* spec 6 step 1 */
#define RT_OUT           0x40   /* spec 3: vendor, device, host-to-device */
#define RT_IN            0xc0   /* spec 3: vendor, device, device-to-host */
#define IDX_CHAN_A       1      /* spec 3.1 */
#define CTRL_TIMEOUT_MS  1000   /* judgement call, see log */

#define N_IN_XFERS       4      /* spec 4: "at most 4 in flight" */
#define IN_XFER_LEN      4096   /* spec 4 */
#define DEFAULT_PKT      512    /* spec 2: wMaxPacketSize */
#define HDR_LEN          2      /* spec 4: "02 00" per IN packet */
#define ACC_SIZE         (64 * 1024)

/* ------------------------------------------------------------------------ */

struct ft4222u {
    struct lu_api lu;
    void *ctx;
    void *h;
    int claimed;
    int pkt;                              /* IN max packet size */

    struct lu_transfer *in[N_IN_XFERS];
    uint8_t *inbuf[N_IN_XFERS];
    int in_busy[N_IN_XFERS];

    struct lu_transfer *out;
    uint8_t outbuf[FT4222U_FRAME_SIZE];
    int out_busy;
    int out_done;
    int out_status;

    uint8_t acc[ACC_SIZE];                /* header-stripped IN data */
    size_t acc_len;

    int fatal;                            /* sticky FT4222U_ERR_* from callbacks */
    int closing;
    int dirty;                            /* previous frame was abandoned */

    uint8_t info1[13]; size_t info1_len;  /* 0x20 value 0x0001 reply */
    uint8_t info0[12]; size_t info0_len;  /* 0x20 value 0x0000 reply */

    struct ft4222u_stats st;
    char errmsg[256];
};

static void set_err(struct ft4222u *d, const char *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(d->errmsg, sizeof d->errmsg, fmt, ap);
    va_end(ap);
}

static const char *lu_err(struct ft4222u *d, int code)
{
    if (d->lu.error_name) return d->lu.error_name(code);
    return "libusb error";
}

static int64_t now_ms(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (int64_t)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

/* ---------------------------- libusb loading ----------------------------- */

static int load_libusb(struct ft4222u *d)
{
#if defined(__APPLE__)
    /* Bare name first (DYLD search paths), then the usual Homebrew/MacPorts
     * prefixes, which dlopen() does not search by default. */
    static const char *names[] = {
        "libusb-1.0.0.dylib",
        "/opt/homebrew/lib/libusb-1.0.0.dylib",
        "/usr/local/lib/libusb-1.0.0.dylib",
        "/opt/local/lib/libusb-1.0.0.dylib",
        NULL
    };
#else
    static const char *names[] = { "libusb-1.0.so.0", NULL };
#endif
    for (int i = 0; names[i] && !d->lu.dl; i++)
        d->lu.dl = dlopen(names[i], RTLD_NOW | RTLD_LOCAL);
    if (!d->lu.dl) {
        const char *e = dlerror();
        set_err(d, "cannot load libusb-1.0 (%s); install libusb-1.0", e ? e : "not found");
        return FT4222U_ERR_NOLIB;
    }

/*
 * dlsym() returns void *. Copy its bytes into the function pointer with
 * memcpy rather than storing through a void ** cast, which would access a
 * function-pointer object through an lvalue of another type (C11 6.5p7).
 * POSIX guarantees void * and function pointers have the same
 * representation.
 */
#define LOAD(field, sym)                                                     \
    do {                                                                     \
        void *p_ = dlsym(d->lu.dl, sym);                                     \
        memcpy(&d->lu.field, &p_, sizeof d->lu.field);                       \
        if (!p_) {                                                           \
            set_err(d, "libusb-1.0 is missing symbol %s", sym);              \
            return FT4222U_ERR_NOLIB;                                        \
        }                                                                    \
    } while (0)

    LOAD(init, "libusb_init");
    LOAD(exit, "libusb_exit");
    LOAD(get_device_list, "libusb_get_device_list");
    LOAD(free_device_list, "libusb_free_device_list");
    LOAD(get_device_descriptor, "libusb_get_device_descriptor");
    LOAD(open, "libusb_open");
    LOAD(close, "libusb_close");
    LOAD(get_device, "libusb_get_device");
    LOAD(get_max_packet_size, "libusb_get_max_packet_size");
    LOAD(claim_interface, "libusb_claim_interface");
    LOAD(release_interface, "libusb_release_interface");
    LOAD(control_transfer, "libusb_control_transfer");
    LOAD(alloc_transfer, "libusb_alloc_transfer");
    LOAD(free_transfer, "libusb_free_transfer");
    LOAD(submit_transfer, "libusb_submit_transfer");
    LOAD(cancel_transfer, "libusb_cancel_transfer");
    LOAD(handle_events_timeout_completed, "libusb_handle_events_timeout_completed");
    LOAD(error_name, "libusb_error_name");
#undef LOAD
    /* Optional (libusb >= 1.0.16). */
    {
        void *p = dlsym(d->lu.dl, "libusb_set_auto_detach_kernel_driver");
        memcpy(&d->lu.set_auto_detach_kernel_driver, &p,
               sizeof d->lu.set_auto_detach_kernel_driver);
    }
    return FT4222U_OK;
}

/* ---------------------------- event pumping ------------------------------ */

/* Run libusb's event loop for at most max_ms. */
static int pump(struct ft4222u *d, int max_ms)
{
    if (max_ms < 1) max_ms = 1;
    struct timeval tv = { max_ms / 1000, (max_ms % 1000) * 1000 };
    int r = d->lu.handle_events_timeout_completed(d->ctx, &tv, NULL);
    if (r < 0 && r != LU_ERROR_INTERRUPTED) {
        set_err(d, "libusb event handling failed: %s", lu_err(d, r));
        return r == LU_ERROR_NO_DEVICE ? FT4222U_ERR_GONE : FT4222U_ERR_USB;
    }
    return FT4222U_OK;
}

static int any_busy(const struct ft4222u *d)
{
    if (d->out_busy) return 1;
    for (int i = 0; i < N_IN_XFERS; i++)
        if (d->in_busy[i]) return 1;
    return 0;
}

/* ---------------------------- bulk callbacks ----------------------------- */

static void set_fatal(struct ft4222u *d, int code, const char *what, int status)
{
    if (d->fatal) return;
    d->fatal = code;
    set_err(d, "%s failed (transfer status %d)", what, status);
}

/*
 * Spec 4: each max-packet-size piece of an IN transfer begins with a 2-byte
 * header ("02 00" in every observed packet; meaning Unknown), followed by up
 * to (packet size - 2) data bytes. A transfer's data is the concatenation of
 * its packets with those headers removed. Only the last packet of a transfer
 * can be shorter than the packet size.
 */
static void absorb_in(struct ft4222u *d, const uint8_t *buf, int len)
{
    for (int off = 0; off < len; off += d->pkt) {
        int n = len - off;
        if (n > d->pkt) n = d->pkt;
        d->st.in_packets++;
        if (n < HDR_LEN) {
            if (!d->fatal) {
                d->fatal = FT4222U_ERR_PROTO;
                set_err(d, "IN packet of %d byte(s) has no room for its 2-byte header", n);
            }
            return;
        }
        if (buf[off] != 0x02 || buf[off + 1] != 0x00) {
            /* Never observed; header meaning is Unknown (spec 4), so count
             * it for diagnostics but keep the data. */
            d->st.odd_headers++;
            d->st.last_odd_header[0] = buf[off];
            d->st.last_odd_header[1] = buf[off + 1];
        }
        size_t data = (size_t)(n - HDR_LEN);
        if (data == 0) {
            d->st.header_only++;
            continue;
        }
        if (d->acc_len + data > ACC_SIZE) {
            /* Nobody is consuming (no frame in progress for a long time):
             * drop the oldest data; it would be discarded as stale anyway. */
            d->st.discarded_bytes += d->acc_len;
            d->acc_len = 0;
        }
        memcpy(d->acc + d->acc_len, buf + off + HDR_LEN, data);
        d->acc_len += data;
    }
}

static void in_cb(struct lu_transfer *t)
{
    struct ft4222u *d = t->user_data;
    int i;
    for (i = 0; i < N_IN_XFERS; i++)
        if (d->in[i] == t) break;
    if (i == N_IN_XFERS) return;
    d->in_busy[i] = 0;

    switch (t->status) {
    case LU_TRANSFER_COMPLETED:
        absorb_in(d, t->buffer, t->actual_length);
        break;
    case LU_TRANSFER_CANCELLED:
        return;
    case LU_TRANSFER_TIMED_OUT:   /* IN transfers have no timeout; tolerate */
        absorb_in(d, t->buffer, t->actual_length);
        break;
    case LU_TRANSFER_NO_DEVICE:
        set_fatal(d, FT4222U_ERR_GONE, "bulk IN", t->status);
        return;
    default:                      /* ERROR, STALL, OVERFLOW */
        set_fatal(d, FT4222U_ERR_USB, "bulk IN", t->status);
        return;
    }

    if (d->closing || d->fatal) return;
    int r = d->lu.submit_transfer(t);
    if (r == LU_SUCCESS) {
        d->in_busy[i] = 1;
    } else {
        /* r is a libusb error code, not a transfer status. */
        if (!d->fatal) {
            d->fatal = r == LU_ERROR_NO_DEVICE ? FT4222U_ERR_GONE : FT4222U_ERR_USB;
            set_err(d, "resubmitting bulk IN failed: %s", lu_err(d, r));
        }
    }
}

static void out_cb(struct lu_transfer *t)
{
    struct ft4222u *d = t->user_data;
    d->out_busy = 0;
    d->out_done = 1;
    d->out_status = t->status;
}

/* ---------------------------- control requests --------------------------- */

static int ctrl_out(struct ft4222u *d, uint8_t req, uint16_t val, uint16_t idx)
{
    int r = d->lu.control_transfer(d->h, RT_OUT, req, val, idx, NULL, 0, CTRL_TIMEOUT_MS);
    if (r < 0) {
        set_err(d, "vendor request 0x%02x value 0x%04x index %u failed: %s",
                req, val, idx, lu_err(d, r));
        return r == LU_ERROR_NO_DEVICE ? FT4222U_ERR_GONE : FT4222U_ERR_USB;
    }
    return FT4222U_OK;
}

static int ctrl_in(struct ft4222u *d, uint8_t req, uint16_t val, uint16_t idx,
                   uint8_t *buf, uint16_t len, size_t *got)
{
    int r = d->lu.control_transfer(d->h, RT_IN, req, val, idx, buf, len, CTRL_TIMEOUT_MS);
    if (r < 0) {
        set_err(d, "vendor read 0x%02x value 0x%04x index %u failed: %s",
                req, val, idx, lu_err(d, r));
        return r == LU_ERROR_NO_DEVICE ? FT4222U_ERR_GONE : FT4222U_ERR_USB;
    }
    if (got) *got = (size_t)r;
    return FT4222U_OK;
}

/*
 * Spec 3.2: purge = request 0x00 value 1 (RX) six times, then value 2 (TX)
 * once, index 1. Why six is Unknown; the count is replayed as observed.
 */
static int purge(struct ft4222u *d)
{
    int r;
    for (int i = 0; i < 6; i++)
        if ((r = ctrl_out(d, 0x00, 0x0001, IDX_CHAN_A)) != FT4222U_OK) return r;
    return ctrl_out(d, 0x00, 0x0002, IDX_CHAN_A);
}

/* ---------------------------- open --------------------------------------- */

static int find_and_open(struct ft4222u *d)
{
    void **list = NULL;
    long n = d->lu.get_device_list(d->ctx, &list);
    if (n < 0) {
        set_err(d, "cannot list USB devices: %s", lu_err(d, (int)n));
        return FT4222U_ERR_USB;
    }
    int rc = FT4222U_ERR_NODEV;
    for (long i = 0; i < n; i++) {
        struct lu_device_descriptor desc;
        if (d->lu.get_device_descriptor(list[i], &desc) != LU_SUCCESS) continue;
        if (desc.idVendor != FT4222U_VID || desc.idProduct != FT4222U_PID) continue;
        int r = d->lu.open(list[i], &d->h);
        if (r == LU_SUCCESS) {
            rc = FT4222U_OK;
            break;
        }
        d->h = NULL;
        if (r == LU_ERROR_ACCESS)
            set_err(d, "permission denied opening the FT4222H (%04x:%04x); "
                       "a udev rule granting access is needed", FT4222U_VID, FT4222U_PID);
        else
            set_err(d, "cannot open the FT4222H: %s", lu_err(d, r));
        rc = FT4222U_ERR_USB;
        break;                     /* spec: first 0403:601c device only */
    }
    d->lu.free_device_list(list, 1);
    if (rc == FT4222U_ERR_NODEV)
        set_err(d, "no FT4222H (USB %04x:%04x) found; is the radio on and SCU-LAN10 set to ON?",
                FT4222U_VID, FT4222U_PID);
    return rc;
}

static int start_in_stream(struct ft4222u *d)
{
    for (int i = 0; i < N_IN_XFERS; i++) {
        struct lu_transfer *t = d->in[i];
        t->dev_handle = d->h;
        t->flags = 0;
        t->endpoint = EP_IN;
        t->type = LU_TRANSFER_TYPE_BULK;
        t->timeout = 0;
        t->buffer = d->inbuf[i];
        t->length = IN_XFER_LEN;
        t->callback = in_cb;
        t->user_data = d;
        t->num_iso_packets = 0;
        int r = d->lu.submit_transfer(t);
        if (r != LU_SUCCESS) {
            set_err(d, "cannot queue bulk IN transfer: %s", lu_err(d, r));
            return r == LU_ERROR_NO_DEVICE ? FT4222U_ERR_GONE : FT4222U_ERR_USB;
        }
        d->in_busy[i] = 1;
    }
    return FT4222U_OK;
}

static int do_open(struct ft4222u *d)
{
    int r;
    if ((r = load_libusb(d)) != FT4222U_OK) return r;

    r = d->lu.init(&d->ctx);
    if (r != LU_SUCCESS) {
        d->ctx = NULL;
        set_err(d, "libusb_init failed: %s", lu_err(d, r));
        return FT4222U_ERR_USB;
    }

    /* Spec 6 step 1: open 0403:601c, claim interface 0. */
    if ((r = find_and_open(d)) != FT4222U_OK) return r;

    if (d->lu.set_auto_detach_kernel_driver)
        (void)d->lu.set_auto_detach_kernel_driver(d->h, 1);   /* unsupported on macOS: ignore */

    r = d->lu.claim_interface(d->h, IFACE);
    if (r != LU_SUCCESS) {
        set_err(d, "cannot claim FT4222H interface 0: %s%s", lu_err(d, r),
                r == LU_ERROR_BUSY ? " (is another program using the radio's scope?)" : "");
        return r == LU_ERROR_NO_DEVICE ? FT4222U_ERR_GONE : FT4222U_ERR_USB;
    }
    d->claimed = 1;

    d->pkt = d->lu.get_max_packet_size(d->lu.get_device(d->h), EP_IN);
    if (d->pkt <= HDR_LEN) d->pkt = DEFAULT_PKT;

    for (int i = 0; i < N_IN_XFERS; i++) {
        d->in[i] = d->lu.alloc_transfer(0);
        d->inbuf[i] = malloc(IN_XFER_LEN);
        if (!d->in[i] || !d->inbuf[i]) {
            set_err(d, "out of memory");
            return FT4222U_ERR_NOMEM;
        }
    }
    d->out = d->lu.alloc_transfer(0);
    if (!d->out) {
        set_err(d, "out of memory");
        return FT4222U_ERR_NOMEM;
    }

    /*
     * Start-up sequence: the vendor requests of the FTDI capture, in the
     * captured order. Spec section 6 lists the required ones; requests the
     * spec marks optional/Unknown (0x05, 0x0a, all four 0x20 reads) are
     * replayed too, in their captured positions, per the clean-room brief
     * "where the spec says Unknown, replay exactly what the capture shows".
     * The interleaved standard GET_DESCRIPTOR(string) requests are not
     * replayed (spec 3.8: open-by-description only).
     */
    uint8_t tmp[16];

    /* Spec 3.2 / 6 step 2: reset at open (Inferred). */
    if ((r = ctrl_out(d, 0x00, 0x0000, 0x0000)) != FT4222U_OK) return r;
    /* Spec 3.2 / 6 step 3: purge RX x6, TX x1, index 1. */
    if ((r = purge(d)) != FT4222U_OK) return r;
    /* Spec 3.3: Unknown, 2-byte read, index 0. Reply ignored. */
    if ((r = ctrl_in(d, 0x05, 0x0000, 0x0000, tmp, 2, NULL)) != FT4222U_OK) return r;
    /* Spec 3.4: Unknown, 1-byte read, index 1. Reply ignored. */
    if ((r = ctrl_in(d, 0x0a, 0x0000, IDX_CHAN_A, tmp, 1, NULL)) != FT4222U_OK) return r;
    /* Spec 3.5 / 6 step 4: latency timer = 2 ms (Inferred). */
    if ((r = ctrl_out(d, 0x09, 0x0002, IDX_CHAN_A)) != FT4222U_OK) return r;
    /* Spec 3.6 / 6 step 5: information reads, meaning Unknown; kept for logging. */
    if ((r = ctrl_in(d, 0x20, 0x0001, IDX_CHAN_A, d->info1, sizeof d->info1, &d->info1_len)) != FT4222U_OK) return r;
    if ((r = ctrl_in(d, 0x20, 0x0000, IDX_CHAN_A, d->info0, sizeof d->info0, &d->info0_len)) != FT4222U_OK) return r;
    if ((r = ctrl_in(d, 0x20, 0x06b1, IDX_CHAN_A, tmp, 1, NULL)) != FT4222U_OK) return r;
    if ((r = ctrl_in(d, 0x20, 0x0004, IDX_CHAN_A, tmp, 1, NULL)) != FT4222U_OK) return r;

    /*
     * Spec 3.7 / 6 step 6: configuration, request 0x21, index 1, exact
     * values and order. Names are the spec's; "provisional"/"unknown" ones
     * are replayed as observed:
     *   0x0049 unknown | 0x0142 io lines=1 (provisional) | 0x0644 clock
     *   divider /64 (firm) | 0x0145 cpol=1 (provisional) | 0x0046 cpha=0
     *   (provisional) | 0x0043 unknown | 0x0148 chip-select mask=1
     *   (provisional) | 0x0305 SPI master mode (provisional) | 0x0004 system
     *   clock 60 MHz (value firm, name provisional). Order: SPI settings,
     *   then mode, then system clock (spec 3.7, Observed).
     */
    static const uint16_t cfg[] = {
        0x0049, 0x0142, 0x0644, 0x0145, 0x0046, 0x0043, 0x0148, 0x0305, 0x0004
    };
    for (size_t i = 0; i < sizeof cfg / sizeof cfg[0]; i++)
        if ((r = ctrl_out(d, 0x21, cfg[i], IDX_CHAN_A)) != FT4222U_OK) return r;

    /* Spec 6 step 7: purge again. */
    if ((r = purge(d)) != FT4222U_OK) return r;

    /*
     * Spec 6 step 8 / 4: keep 4 x 4096-byte bulk IN transfers queued. (FTDI
     * queued them earlier, before the latency request; the spec's start-up
     * list puts them here. Until data is clocked they only return
     * header-only packets, which carry nothing. See the log.)
     */
    memset(d->outbuf, 0xff, sizeof d->outbuf);
    if ((r = start_in_stream(d)) != FT4222U_OK) return r;
    return FT4222U_OK;
}

int ft4222u_open(struct ft4222u **out, char *err, size_t errlen)
{
    if (out) *out = NULL;
    if (!out) {
        if (err && errlen) snprintf(err, errlen, "%s", ft4222u_strerror(FT4222U_ERR_ARG));
        return FT4222U_ERR_ARG;
    }
    struct ft4222u *d = calloc(1, sizeof *d);
    if (!d) {
        if (err && errlen) snprintf(err, errlen, "out of memory");
        return FT4222U_ERR_NOMEM;
    }
    int r = do_open(d);
    if (r != FT4222U_OK) {
        if (err && errlen) snprintf(err, errlen, "%s", d->errmsg);
        ft4222u_close(d);
        return r;
    }
    *out = d;
    return FT4222U_OK;
}

/* ---------------------------- streaming ---------------------------------- */

/*
 * A frame was abandoned (timeout): its OUT transfer may still be clocking and
 * its IN data may still be arriving. Wait for the OUT to finish (cancel it if
 * it does not), let the device's latency timer flush what is left, and throw
 * it all away so the next frame starts aligned. Not covered by the capture
 * (no timeouts happened there): a judgement call, see the log.
 */
static int recover(struct ft4222u *d)
{
    int64_t end = now_ms() + 1000;
    int cancelled = 0;
    while (d->out_busy && !d->fatal) {
        int64_t left = end - now_ms();
        if (left <= 0) {
            if (cancelled) {
                set_err(d, "stuck bulk OUT transfer did not cancel");
                return FT4222U_ERR_USB;
            }
            d->lu.cancel_transfer(d->out);
            cancelled = 1;
            end = now_ms() + 1000;
            continue;
        }
        int r = pump(d, (int)left);
        if (r != FT4222U_OK) return r;
    }
    /* Drain: 50 ms is 25 latency periods (2 ms) of quiet. */
    int64_t drain_end = now_ms() + 50;
    while (!d->fatal) {
        int64_t left = drain_end - now_ms();
        if (left <= 0) break;
        int r = pump(d, (int)left);
        if (r != FT4222U_OK) return r;
    }
    if (d->fatal) return d->fatal;
    d->st.discarded_bytes += d->acc_len;
    d->acc_len = 0;
    d->dirty = 0;
    return FT4222U_OK;
}

int ft4222u_read_frame(struct ft4222u *d, uint8_t frame[FT4222U_FRAME_SIZE], int timeout_ms)
{
    if (!d || !frame) return FT4222U_ERR_ARG;
    if (d->fatal) return d->fatal;
    if (timeout_ms <= 0) timeout_ms = 1000;

    int r;
    if (d->dirty && (r = recover(d)) != FT4222U_OK) return r;

    /*
     * Data received while no frame was being clocked cannot belong to this
     * frame (the SPI master only clocks while OUT data is supplied, spec 4
     * Inferred), so drop it.
     */
    if (d->acc_len) {
        d->st.discarded_bytes += d->acc_len;
        d->acc_len = 0;
    }

    /* Spec 4: one 4096-byte bulk OUT of 0xff per frame on 0x02. */
    struct lu_transfer *t = d->out;
    t->dev_handle = d->h;
    t->flags = 0;
    t->endpoint = EP_OUT;
    t->type = LU_TRANSFER_TYPE_BULK;
    t->timeout = (unsigned int)timeout_ms;
    t->buffer = d->outbuf;
    t->length = FT4222U_FRAME_SIZE;
    t->callback = out_cb;
    t->user_data = d;
    t->num_iso_packets = 0;
    d->out_done = 0;
    d->out_status = 0;
    r = d->lu.submit_transfer(t);
    if (r != LU_SUCCESS) {
        set_err(d, "cannot submit bulk OUT: %s", lu_err(d, r));
        if (r == LU_ERROR_NO_DEVICE) d->fatal = FT4222U_ERR_GONE;
        return r == LU_ERROR_NO_DEVICE ? FT4222U_ERR_GONE : FT4222U_ERR_USB;
    }
    d->out_busy = 1;

    int64_t deadline = now_ms() + timeout_ms;
    /*
     * Done when the OUT has finished and a whole frame is in, or as soon as
     * the OUT has finished with an error: no more data can arrive for this
     * frame then, and waiting would only pump header-only IN packets until
     * the deadline.
     */
    while (!d->fatal &&
           !(d->out_done &&
             (d->out_status != LU_TRANSFER_COMPLETED || d->acc_len >= FT4222U_FRAME_SIZE))) {
        int64_t left = deadline - now_ms();
        if (left <= 0) break;
        if ((r = pump(d, (int)left)) != FT4222U_OK) {
            d->dirty = 1;
            return r;
        }
    }

    if (d->fatal) return d->fatal;

    if (!d->out_done) {
        d->dirty = 1;
        set_err(d, "frame timed out after %d ms (bulk OUT not finished, %zu of %d bytes in)",
                timeout_ms, d->acc_len, FT4222U_FRAME_SIZE);
        return FT4222U_ERR_TIMEOUT;
    }
    if (d->out_status != LU_TRANSFER_COMPLETED) {
        d->dirty = 1;
        if (d->out_status == LU_TRANSFER_NO_DEVICE) {
            d->fatal = FT4222U_ERR_GONE;
            set_err(d, "device disconnected during bulk OUT");
            return FT4222U_ERR_GONE;
        }
        if (d->out_status == LU_TRANSFER_TIMED_OUT) {
            set_err(d, "bulk OUT timed out after %d ms", timeout_ms);
            return FT4222U_ERR_TIMEOUT;
        }
        set_err(d, "bulk OUT failed (transfer status %d)", d->out_status);
        return FT4222U_ERR_USB;
    }
    if (d->acc_len < FT4222U_FRAME_SIZE) {
        d->dirty = 1;
        set_err(d, "frame timed out after %d ms (%zu of %d bytes in)",
                timeout_ms, d->acc_len, FT4222U_FRAME_SIZE);
        return FT4222U_ERR_TIMEOUT;
    }

    memcpy(frame, d->acc, FT4222U_FRAME_SIZE);
    size_t rest = d->acc_len - FT4222U_FRAME_SIZE;
    if (rest) memmove(d->acc, d->acc + FT4222U_FRAME_SIZE, rest);
    d->acc_len = rest;    /* never observed; dropped as stale at next frame */
    d->st.frames++;
    return FT4222U_OK;
}

/* ---------------------------- close -------------------------------------- */

void ft4222u_close(struct ft4222u *d)
{
    if (!d) return;
    int leak = 0;

    if (d->ctx) {
        /*
         * Spec 5: FTDI sends no control requests at shutdown; neither do we.
         * Cancel what is in flight and wait for libusb to hand it back
         * (cancelled transfers complete through the event loop).
         */
        d->closing = 1;
        for (int i = 0; i < N_IN_XFERS; i++)
            if (d->in_busy[i]) d->lu.cancel_transfer(d->in[i]);
        if (d->out_busy) d->lu.cancel_transfer(d->out);

        int64_t end = now_ms() + 2000;
        while (any_busy(d)) {
            int64_t left = end - now_ms();
            if (left <= 0) break;
            struct timeval tv = { 0, 100 * 1000 };
            if (left < 100) tv.tv_usec = (suseconds_t)(left * 1000);
            int r = d->lu.handle_events_timeout_completed(d->ctx, &tv, NULL);
            if (r < 0 && r != LU_ERROR_INTERRUPTED) break;
        }
        /* Freeing an in-flight transfer is undefined: if any is still
         * outstanding, leak the transfers, handle and context instead. */
        leak = any_busy(d);
    }

    if (!leak) {
        for (int i = 0; i < N_IN_XFERS; i++) {
            if (d->in[i]) d->lu.free_transfer(d->in[i]);
            free(d->inbuf[i]);
        }
        if (d->out) d->lu.free_transfer(d->out);
        if (d->h) {
            if (d->claimed) d->lu.release_interface(d->h, IFACE);
            d->lu.close(d->h);
        }
        if (d->ctx) d->lu.exit(d->ctx);
        if (d->lu.dl) dlclose(d->lu.dl);
        free(d);
    }
    /* else: deliberately leaked (see above); d stays allocated because the
     * leaked transfers' user_data points at it. */
}

const char *ft4222u_last_error(const struct ft4222u *d)
{
    return d ? d->errmsg : "no handle";
}

void ft4222u_get_stats(const struct ft4222u *d, struct ft4222u_stats *st)
{
    if (!st) return;
    if (!d) { memset(st, 0, sizeof *st); return; }
    *st = d->st;
}

size_t ft4222u_chip_info(const struct ft4222u *d, int which, uint8_t *buf, size_t len)
{
    if (!d || !buf) return 0;
    const uint8_t *src = which == 1 ? d->info1 : which == 0 ? d->info0 : NULL;
    size_t n = which == 1 ? d->info1_len : which == 0 ? d->info0_len : 0;
    if (!src) return 0;
    if (n > len) n = len;
    memcpy(buf, src, n);
    return n;
}

#endif /* POSIX */
