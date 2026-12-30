/*
 * ft4222-usb.h - FT4222H SPI master over libusb-1.0, for the Yaesu FT-710
 * spectrum scope.
 *
 * Clean-room implementation written only from docs/ft4222-usb-protocol.md
 * (an observed USB capture of FTDI's libft4222 driving the radio) and the
 * libusb-1.0 public API. See docs/ft4222-cleanroom-log.md for the sources
 * used and every judgement call.
 *
 * libusb-1.0 is loaded at run time with dlopen(): nothing links against it,
 * so a program using this module builds and starts without libusb installed
 * and only ft4222u_open() fails (FT4222U_ERR_NOLIB).
 *
 * Linux and macOS only. On Windows every call fails with FT4222U_ERR_NOLIB
 * (Windows uses FTDI's own libft4222 through a different path).
 *
 * Not thread-safe: use one handle from one thread.
 *
 * Copyright 2026 RigControl Web contributors. SPDX-License-Identifier: Apache-2.0
 */
#ifndef FT4222_USB_H
#define FT4222_USB_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define FT4222U_VID        0x0403
#define FT4222U_PID        0x601c
#define FT4222U_FRAME_SIZE 4096

/* Return codes (0 = success). */
#define FT4222U_OK           0
#define FT4222U_ERR_NOLIB   -1  /* libusb-1.0 could not be loaded, or platform unsupported */
#define FT4222U_ERR_NODEV   -2  /* no 0403:601c device found */
#define FT4222U_ERR_USB     -3  /* a libusb call or transfer failed */
#define FT4222U_ERR_TIMEOUT -4  /* the frame did not complete in time */
#define FT4222U_ERR_PROTO   -5  /* the device returned data that breaks the observed format */
#define FT4222U_ERR_NOMEM   -6
#define FT4222U_ERR_GONE    -7  /* the device was unplugged / powered off */
#define FT4222U_ERR_ARG     -8

struct ft4222u;

/* Statistics for diagnostics (all counters since open). */
struct ft4222u_stats {
    uint64_t frames;            /* frames returned by ft4222u_read_frame() */
    uint64_t in_packets;        /* IN packets seen (each with a 2-byte header) */
    uint64_t header_only;       /* IN packets that carried no data */
    uint64_t odd_headers;       /* IN packets whose header was not 02 00 */
    uint64_t discarded_bytes;   /* data bytes thrown away as stale (see .c) */
    uint8_t  last_odd_header[2];
};

/*
 * Find the first 0403:601c device, claim interface 0, run the start-up
 * sequence from docs/ft4222-usb-protocol.md section 6 and start the IN
 * stream. On failure *out is NULL, a message is written to err (if non-NULL)
 * and a negative FT4222U_ERR_* code is returned.
 */
int ft4222u_open(struct ft4222u **out, char *err, size_t errlen);

/*
 * Clock one 4096-byte SPI transfer (4096 x 0xff out) and return the 4096
 * bytes read back, with the per-packet headers removed. timeout_ms bounds
 * the whole frame (<= 0 means 1000 ms). Returns 0 or a negative
 * FT4222U_ERR_* code. After FT4222U_ERR_GONE or FT4222U_ERR_USB the caller
 * should close and reopen.
 */
int ft4222u_read_frame(struct ft4222u *d, uint8_t frame[FT4222U_FRAME_SIZE], int timeout_ms);

/* Release everything. Safe with NULL and after a partial open. */
void ft4222u_close(struct ft4222u *d);

/* Last error text for this handle (never NULL). */
const char *ft4222u_last_error(const struct ft4222u *d);

/* Counters, for diagnostics. */
void ft4222u_get_stats(const struct ft4222u *d, struct ft4222u_stats *st);

/*
 * The raw replies to the two information reads made at open (spec 3.6,
 * request 0x20 value 0x0001 and 0x0000). Their meaning is unknown; they are
 * kept for logging only. Returns the number of bytes copied.
 */
size_t ft4222u_chip_info(const struct ft4222u *d, int which, uint8_t *buf, size_t len);

/* Human-readable name of a return code. */
const char *ft4222u_strerror(int code);

#ifdef __cplusplus
}
#endif

#endif /* FT4222_USB_H */
