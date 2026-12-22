/*
 * Unit and ABI tests for ft4222-scope-reader.c's native libusb-1.0 backend.
 *
 * Build & run (Linux):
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

/* Verify exact ABI parity between our dlopen structs and real libusb-1.0 */
#define CHECK_STRUCT(ours, theirs) \
    _Static_assert(sizeof(struct ours) == sizeof(struct theirs), "sizeof mismatch: " #ours)
#define CHECK_FIELD(ours, theirs, field) \
    _Static_assert(offsetof(struct ours, field) == offsetof(struct theirs, field), \
                   "offsetof mismatch: " #ours "." #field)

CHECK_STRUCT(lusb_device_descriptor, libusb_device_descriptor);
CHECK_FIELD(lusb_device_descriptor, libusb_device_descriptor, idVendor);
CHECK_FIELD(lusb_device_descriptor, libusb_device_descriptor, idProduct);
CHECK_FIELD(lusb_device_descriptor, libusb_device_descriptor, bNumConfigurations);

CHECK_STRUCT(lusb_endpoint_descriptor, libusb_endpoint_descriptor);
CHECK_FIELD(lusb_endpoint_descriptor, libusb_endpoint_descriptor, bEndpointAddress);
CHECK_FIELD(lusb_endpoint_descriptor, libusb_endpoint_descriptor, bmAttributes);
CHECK_FIELD(lusb_endpoint_descriptor, libusb_endpoint_descriptor, wMaxPacketSize);
CHECK_FIELD(lusb_endpoint_descriptor, libusb_endpoint_descriptor, extra);

CHECK_STRUCT(lusb_interface_descriptor, libusb_interface_descriptor);
CHECK_FIELD(lusb_interface_descriptor, libusb_interface_descriptor, bInterfaceNumber);
CHECK_FIELD(lusb_interface_descriptor, libusb_interface_descriptor, bNumEndpoints);
CHECK_FIELD(lusb_interface_descriptor, libusb_interface_descriptor, endpoint);

CHECK_STRUCT(lusb_interface, libusb_interface);
CHECK_FIELD(lusb_interface, libusb_interface, altsetting);
CHECK_FIELD(lusb_interface, libusb_interface, num_altsetting);

CHECK_STRUCT(lusb_config_descriptor, libusb_config_descriptor);
CHECK_FIELD(lusb_config_descriptor, libusb_config_descriptor, bNumInterfaces);
CHECK_FIELD(lusb_config_descriptor, libusb_config_descriptor, interface);

CHECK_STRUCT(lusb_iso_packet_descriptor, libusb_iso_packet_descriptor);
CHECK_STRUCT(lusb_transfer, libusb_transfer);
CHECK_FIELD(lusb_transfer, libusb_transfer, dev_handle);
CHECK_FIELD(lusb_transfer, libusb_transfer, flags);
CHECK_FIELD(lusb_transfer, libusb_transfer, endpoint);
CHECK_FIELD(lusb_transfer, libusb_transfer, type);
CHECK_FIELD(lusb_transfer, libusb_transfer, timeout);
CHECK_FIELD(lusb_transfer, libusb_transfer, status);
CHECK_FIELD(lusb_transfer, libusb_transfer, length);
CHECK_FIELD(lusb_transfer, libusb_transfer, actual_length);
CHECK_FIELD(lusb_transfer, libusb_transfer, callback);
CHECK_FIELD(lusb_transfer, libusb_transfer, user_data);
CHECK_FIELD(lusb_transfer, libusb_transfer, buffer);
CHECK_FIELD(lusb_transfer, libusb_transfer, num_iso_packets);

_Static_assert(LUSB_ENDPOINT_IN == LIBUSB_ENDPOINT_IN, "ENDPOINT_IN");
_Static_assert(LUSB_ENDPOINT_OUT == LIBUSB_ENDPOINT_OUT, "ENDPOINT_OUT");
_Static_assert(LUSB_REQUEST_TYPE_VENDOR == LIBUSB_REQUEST_TYPE_VENDOR, "REQUEST_TYPE_VENDOR");
_Static_assert(LUSB_TRANSFER_TYPE_BULK == LIBUSB_TRANSFER_TYPE_BULK, "TRANSFER_TYPE_BULK");
_Static_assert(LUSB_ERROR_ACCESS == LIBUSB_ERROR_ACCESS, "ERROR_ACCESS");
_Static_assert(LUSB_ERROR_NO_DEVICE == LIBUSB_ERROR_NO_DEVICE, "ERROR_NO_DEVICE");
_Static_assert(LUSB_ERROR_NOT_FOUND == LIBUSB_ERROR_NOT_FOUND, "ERROR_NOT_FOUND");
_Static_assert(LUSB_ERROR_BUSY == LIBUSB_ERROR_BUSY, "ERROR_BUSY");
_Static_assert(LUSB_ERROR_TIMEOUT == LIBUSB_ERROR_TIMEOUT, "ERROR_TIMEOUT");
_Static_assert(LUSB_ERROR_INTERRUPTED == LIBUSB_ERROR_INTERRUPTED, "ERROR_INTERRUPTED");
_Static_assert(LUSB_ERROR_NOT_SUPPORTED == LIBUSB_ERROR_NOT_SUPPORTED, "ERROR_NOT_SUPPORTED");
_Static_assert(LUSB_TRANSFER_COMPLETED == LIBUSB_TRANSFER_COMPLETED, "TRANSFER_COMPLETED");
_Static_assert(LUSB_TRANSFER_ERROR == LIBUSB_TRANSFER_ERROR, "TRANSFER_ERROR");
_Static_assert(LUSB_TRANSFER_TIMED_OUT == LIBUSB_TRANSFER_TIMED_OUT, "TRANSFER_TIMED_OUT");
_Static_assert(LUSB_TRANSFER_CANCELLED == LIBUSB_TRANSFER_CANCELLED, "TRANSFER_CANCELLED");
_Static_assert(LUSB_TRANSFER_STALL == LIBUSB_TRANSFER_STALL, "TRANSFER_STALL");
_Static_assert(LUSB_TRANSFER_NO_DEVICE == LIBUSB_TRANSFER_NO_DEVICE, "TRANSFER_NO_DEVICE");
_Static_assert(LUSB_TRANSFER_OVERFLOW == LIBUSB_TRANSFER_OVERFLOW, "TRANSFER_OVERFLOW");

static void test_strip_packets(void) {
    uint8_t out[4096];

    /* 1. Status-only 2-byte keepalive packet -> 0 payload bytes */
    uint8_t keepalive[2] = { 0x01, 0x60 };
    assert(ft4222_strip_in_packets(keepalive, 2, 512, out, sizeof(out)) == 0);

    /* 2. Multi-packet High-Speed transfer: 2 full 512B packets + 1 short 10B packet */
    uint8_t raw[512 * 2 + 10];
    memset(raw, 0, sizeof(raw));
    raw[0] = 0x01; raw[1] = 0x60;
    for (int i = 0; i < 510; i++) raw[2 + i] = (uint8_t)(i & 0xFF);
    raw[512] = 0x01; raw[513] = 0x60;
    for (int i = 0; i < 510; i++) raw[514 + i] = (uint8_t)((i + 100) & 0xFF);
    raw[1024] = 0x01; raw[1025] = 0x60;
    for (int i = 0; i < 8; i++) raw[1026 + i] = (uint8_t)(0xA0 + i);

    int n = ft4222_strip_in_packets(raw, (int)sizeof(raw), 512, out, (int)sizeof(out));
    assert(n == 510 + 510 + 8);
    assert(out[0] == 0x00 && out[509] == (uint8_t)(509 & 0xFF));
    assert(out[510] == 100 && out[1019] == (uint8_t)((509 + 100) & 0xFF));
    assert(out[1020] == 0xA0 && out[1027] == 0xA7);

    /* 3. Truncation at remaining_cap */
    int n2 = ft4222_strip_in_packets(raw, (int)sizeof(raw), 512, out, 600);
    assert(n2 == 600);
    assert(out[599] == (uint8_t)((89 + 100) & 0xFF));

    /* 4. Full-Speed 64-byte packet stride */
    uint8_t fs_raw[64 + 6];
    memset(fs_raw, 0, sizeof(fs_raw));
    fs_raw[0] = 0x01; fs_raw[1] = 0x60;
    for (int i = 0; i < 62; i++) fs_raw[2 + i] = (uint8_t)(0x10 + i);
    fs_raw[64] = 0x01; fs_raw[65] = 0x60;
    for (int i = 0; i < 4; i++) fs_raw[66 + i] = (uint8_t)(0xF0 + i);
    int n3 = ft4222_strip_in_packets(fs_raw, (int)sizeof(fs_raw), 64, out, (int)sizeof(out));
    assert(n3 == 66);
    assert(out[0] == 0x10 && out[61] == (uint8_t)(0x10 + 61));
    assert(out[62] == 0xF0 && out[65] == 0xF3);

    /* 5. Invalid/degenerate inputs */
    assert(ft4222_strip_in_packets(raw, 0, 512, out, 100) == 0);
    assert(ft4222_strip_in_packets(raw, 10, 2, out, 100) == 0);
    assert(ft4222_strip_in_packets(raw, 10, 512, out, 0) == 0);
}

static void test_out_cb_fast_fail(void) {
    lusb_spi_xfer_state_t st;
    struct lusb_transfer xfer;

    /* STALL sets in_err immediately */
    memset(&st, 0, sizeof(st));
    memset(&xfer, 0, sizeof(xfer));
    st.out_in_flight = 1;
    xfer.user_data = &st;
    xfer.status = LUSB_TRANSFER_STALL;
    xfer.length = 4096;
    xfer.actual_length = 0;
    lusb_out_cb(&xfer);
    assert(st.out_in_flight == 0);
    assert(st.out_done == 1);
    assert(st.out_ok == 0);
    assert(st.in_err == LUSB_TRANSFER_STALL);

    /* Short OUT write sets LUSB_TRANSFER_ERROR immediately */
    memset(&st, 0, sizeof(st));
    memset(&xfer, 0, sizeof(xfer));
    st.out_in_flight = 1;
    xfer.user_data = &st;
    xfer.status = LUSB_TRANSFER_COMPLETED;
    xfer.length = 4096;
    xfer.actual_length = 512;
    lusb_out_cb(&xfer);
    assert(st.out_done == 1);
    assert(st.out_ok == 0);
    assert(st.in_err == LUSB_TRANSFER_ERROR);

    /* Full OUT write succeeds with in_err == 0 */
    memset(&st, 0, sizeof(st));
    memset(&xfer, 0, sizeof(xfer));
    st.out_in_flight = 1;
    xfer.user_data = &st;
    xfer.status = LUSB_TRANSFER_COMPLETED;
    xfer.length = 4096;
    xfer.actual_length = 4096;
    lusb_out_cb(&xfer);
    assert(st.out_done == 1);
    assert(st.out_ok == 1);
    assert(st.in_err == 0);
}

static void test_dlopen_libusb(void) {
    assert(lusb_load_library() == 1);
    assert(p_lusb_init != NULL);
    assert(p_lusb_exit != NULL);
    assert(p_lusb_control_transfer != NULL);
    assert(p_lusb_bulk_transfer != NULL);
    assert(p_lusb_submit_transfer != NULL);
    assert(p_lusb_handle_events_timeout_completed != NULL);

    lusb_context *ctx = NULL;
    assert(p_lusb_init(&ctx) == LUSB_SUCCESS);
    assert(ctx != NULL);
    p_lusb_exit(ctx);
    close_lib(g_lusb_lib);
    g_lusb_lib = NULL;
}

int main(void) {
    test_strip_packets();
    test_out_cb_fast_fail();
    test_dlopen_libusb();
    printf("ft4222-scope-reader C ABI/unit tests passed\n");
    return 0;
}
