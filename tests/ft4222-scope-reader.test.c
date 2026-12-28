/*
 * Unit and ABI tests for ft4222-scope-reader.c's libusb-1.0 path: the
 * clean-room FT4222H module (ft4222-usb.c, compiled into the reader) and the
 * reader's adapter over it.
 *
 * The module tests (ABI layout, header stripping, the review-d071c8460a
 * error-path checks) were written by the clean-room implementer, from the
 * module's own sources and libusb's public header only; see
 * docs/ft4222-cleanroom-log.md.
 *
 * Build & run (Linux; needs the libusb-1.0 development header):
 *   gcc -Wall -Wextra -Werror -Wno-unused-function -O2 \
 *     -o /tmp/ft4222-scope-reader-test tests/ft4222-scope-reader.test.c -ldl
 *   /tmp/ft4222-scope-reader-test
 */

#include <assert.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#include <libusb-1.0/libusb.h>

#define FT4222_SCOPE_READER_UNIT_TEST
#include "../ft4222-scope-reader.c"

/* ---------- Module: mirrored libusb ABI matches the real header ---------- */

_Static_assert(sizeof(struct lu_device_descriptor) == sizeof(struct libusb_device_descriptor), "desc");
_Static_assert(offsetof(struct lu_device_descriptor, idVendor) ==
               offsetof(struct libusb_device_descriptor, idVendor), "vid");
_Static_assert(offsetof(struct lu_device_descriptor, idProduct) ==
               offsetof(struct libusb_device_descriptor, idProduct), "pid");
#define CHK(f) _Static_assert(offsetof(struct lu_transfer, f) == \
                              offsetof(struct libusb_transfer, f), #f);
CHK(dev_handle) CHK(flags) CHK(endpoint) CHK(type) CHK(timeout) CHK(status)
CHK(length) CHK(actual_length) CHK(callback) CHK(user_data) CHK(buffer)
CHK(num_iso_packets) CHK(iso_packet_desc)
_Static_assert(sizeof(struct lu_transfer) == sizeof(struct libusb_transfer), "xfer");
_Static_assert(LU_TRANSFER_COMPLETED == LIBUSB_TRANSFER_COMPLETED &&
               LU_TRANSFER_STALL == LIBUSB_TRANSFER_STALL &&
               LU_TRANSFER_NO_DEVICE == LIBUSB_TRANSFER_NO_DEVICE &&
               LU_TRANSFER_CANCELLED == LIBUSB_TRANSFER_CANCELLED &&
               LU_TRANSFER_OVERFLOW == LIBUSB_TRANSFER_OVERFLOW, "transfer status");
_Static_assert(LU_ERROR_BUSY == LIBUSB_ERROR_BUSY && LU_ERROR_ACCESS == LIBUSB_ERROR_ACCESS &&
               LU_ERROR_INTERRUPTED == LIBUSB_ERROR_INTERRUPTED &&
               LU_ERROR_NO_DEVICE == LIBUSB_ERROR_NO_DEVICE, "error codes");

/* ---------- Module: per-packet header stripping ---------- */

static void test_absorb_in(void) {
    static struct ft4222u d;
    memset(&d, 0, sizeof d);
    d.pkt = 512;
    /* One frame as observed: a 4096-byte transfer (8 x 512) + an 18-byte transfer */
    static uint8_t a[4096], b[18], want[4096];
    int k = 0;
    for (int p = 0; p < 8; p++) {
        a[p * 512] = 2; a[p * 512 + 1] = 0;
        for (int j = 2; j < 512; j++) { a[p * 512 + j] = (uint8_t)k; want[k] = (uint8_t)k; k++; }
    }
    b[0] = 2; b[1] = 0;
    for (int j = 2; j < 18; j++) { b[j] = (uint8_t)k; want[k] = (uint8_t)k; k++; }
    assert(k == 4096);
    uint8_t hdr[2] = { 2, 0 };
    absorb_in(&d, hdr, 2);
    assert(d.acc_len == 0 && d.st.header_only == 1);
    absorb_in(&d, a, 4096);
    absorb_in(&d, b, 18);
    assert(d.acc_len == 4096 && memcmp(d.acc, want, 4096) == 0);
    assert(d.st.in_packets == 10 && d.st.odd_headers == 0);
    uint8_t one[1] = { 2 };
    absorb_in(&d, one, 1);
    assert(d.fatal == FT4222U_ERR_PROTO);
}

/* ---------- Module: error paths with fake libusb functions ---------- */

static struct lu_transfer t_out, t_in;
static uint8_t t_in_buf[512];
static int t_pumps;

static int fake_submit_ok(struct lu_transfer *t) { (void)t; return LU_SUCCESS; }
static int fake_submit_nodev(struct lu_transfer *t) { (void)t; return LU_ERROR_NO_DEVICE; }
static const char *fake_name(int c) { return c == LU_ERROR_NO_DEVICE ? "LIBUSB_ERROR_NO_DEVICE" : "ERR"; }

/* OUT completes with STALL on the first pump; IN keeps returning header-only packets. */
static int fake_events_stall(void *ctx, struct timeval *tv, int *c) {
    (void)ctx; (void)tv; (void)c;
    t_pumps++;
    t_in.status = LU_TRANSFER_COMPLETED; t_in.actual_length = 2;
    t_in_buf[0] = 2; t_in_buf[1] = 0;
    in_cb(&t_in);
    if (t_pumps == 1) { t_out.status = LU_TRANSFER_STALL; out_cb(&t_out); }
    struct timespec ts = { 0, 2000000 };
    nanosleep(&ts, NULL);
    return 0;
}

static void *fake_devs[1] = { (void *)1 };
static long fake_list(void *ctx, void ***l) { (void)ctx; *l = fake_devs; return 1; }
static void fake_free(void **l, int u) { (void)l; (void)u; }
static int fake_desc_match(void *dev, struct lu_device_descriptor *dd) {
    (void)dev; memset(dd, 0, sizeof *dd); dd->idVendor = FT4222U_VID; dd->idProduct = FT4222U_PID; return 0;
}
static int fake_desc_other(void *dev, struct lu_device_descriptor *dd) {
    (void)dev; memset(dd, 0, sizeof *dd); dd->idVendor = 0x1234; return 0;
}
static int fake_open(void *dev, void **h) { (void)dev; *h = (void *)2; return 0; }

static void test_module_error_paths(void) {
    /* A failed OUT ends the frame at once instead of waiting out the timeout. */
    static struct ft4222u d;
    static uint8_t frame[4096];
    memset(&d, 0, sizeof d);
    d.pkt = 512; d.h = (void *)2; d.out = &t_out; d.in[0] = &t_in; d.inbuf[0] = t_in_buf;
    t_in.user_data = &d; t_in.buffer = t_in_buf; t_in.length = 512;
    d.lu.submit_transfer = fake_submit_ok;
    d.lu.handle_events_timeout_completed = fake_events_stall;
    d.lu.error_name = fake_name;
    int64_t t0 = now_ms();
    int r = ft4222u_read_frame(&d, frame, 2000);
    assert(r == FT4222U_ERR_USB && now_ms() - t0 < 100 && t_pumps == 1);

    /* A failed IN resubmit reports the libusb error name and maps to GONE. */
    static struct ft4222u e;
    memset(&e, 0, sizeof e);
    e.pkt = 512; e.in[0] = &t_in; t_in.user_data = &e;
    e.lu.submit_transfer = fake_submit_nodev; e.lu.error_name = fake_name;
    t_in.status = LU_TRANSFER_COMPLETED; t_in.actual_length = 2;
    in_cb(&t_in);
    assert(e.fatal == FT4222U_ERR_GONE && strstr(e.errmsg, "LIBUSB_ERROR_NO_DEVICE"));

    /* "Not found" text only when nothing matched. */
    static struct ft4222u f, g;
    memset(&f, 0, sizeof f);
    f.lu.get_device_list = fake_list; f.lu.free_device_list = fake_free; f.lu.open = fake_open;
    f.lu.error_name = fake_name; f.lu.get_device_descriptor = fake_desc_match;
    assert(find_and_open(&f) == FT4222U_OK && f.errmsg[0] == 0);
    memset(&g, 0, sizeof g);
    g.lu = f.lu; g.lu.get_device_descriptor = fake_desc_other;
    assert(find_and_open(&g) == FT4222U_ERR_NODEV && strstr(g.errmsg, "no FT4222H"));
}

/* ---------- Reader: libusb availability probe ---------- */

static void test_library_available(void) {
    /* CI installs libusb-1.0, so the module's loader must find every symbol. */
    assert(lusb_library_available() == 1);
}

/* ---------- Reader: adapter keeps the byte stream contiguous ---------- */

static uint32_t fake_counter;
static int fake_frames, fake_fail_after = -1;

static int fake_read_frame(struct ft4222u *d, uint8_t *frame, int timeout_ms) {
    (void)d; (void)timeout_ms;
    if (fake_fail_after >= 0 && fake_frames >= fake_fail_after)
        return FT4222U_ERR_GONE;
    fake_frames++;
    for (int i = 0; i < FT4222U_FRAME_SIZE; i++)
        frame[i] = (uint8_t)(fake_counter++ * 7u + 3u);
    return FT4222U_OK;
}

static void test_adapter_stream(void) {
    static struct ft4222u dummy;
    lusb_read_frame = fake_read_frame;
    g_lusb_dev = &dummy;
    g_lusb_buf_pos = FT4222U_FRAME_SIZE;
    fake_counter = 0; fake_frames = 0; fake_fail_after = -1;

    /* Mixed sizes, as resync_frame() asks for: whole frames, then the rest
     * of a frame after a sync hit, then whole frames again. */
    static const uint16_t sizes[] = { 4096, 100, 3996, 4093, 4096, 1, 4096 };
    static uint8_t buf[FT4222U_FRAME_SIZE];
    uint32_t expect = 0;
    for (size_t s = 0; s < sizeof sizes / sizeof sizes[0]; s++) {
        uint16_t got = 0;
        assert(lusb_spi_single_read(buf, sizes[s], &got) == FT_OK && got == sizes[s]);
        for (int i = 0; i < sizes[s]; i++, expect++)
            assert(buf[i] == (uint8_t)(expect * 7u + 3u));
    }
    /* Only as many frames as the bytes needed (no frame read and dropped). */
    assert(fake_frames == (int)((expect + FT4222U_FRAME_SIZE - 1) / FT4222U_FRAME_SIZE));

    /* A module error is reported as a failed read, with nothing returned. */
    fake_fail_after = fake_frames;
    g_lusb_buf_pos = FT4222U_FRAME_SIZE;
    uint16_t got = 1;
    assert(lusb_spi_single_read(buf, 4096, &got) == 4 && got == 0);

    /* No device: fails without calling the module. */
    g_lusb_dev = NULL;
    int before = fake_frames;
    assert(lusb_spi_single_read(buf, 10, &got) == 4 && got == 0 && fake_frames == before);
    lusb_read_frame = ft4222u_read_frame;
}

int main(void) {
    test_absorb_in();
    test_module_error_paths();
    test_library_available();
    test_adapter_stream();
    printf("ft4222-scope-reader C ABI/unit tests passed\n");
    return 0;
}
