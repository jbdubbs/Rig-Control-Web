/*
 * ft4222-usb-probe.c - test tool for ft4222-usb.c.
 *
 * Opens the FT-710's FT4222H, reads N spectrum frames, checks the FT-710
 * frame sync (ff 01 ee 01 at offset 4092) in every frame and prints the
 * frame count and rate.
 *
 * Build (from the repository root):
 *   gcc -Wall -Wextra -Werror -O2 -I. -o ft4222-usb-probe \
 *       tools/ft4222-usb-probe.c ft4222-usb.c -ldl
 * (-ldl is only needed on glibc < 2.34 and is harmless otherwise.)
 *
 * Usage: ft4222-usb-probe [-r] [-d s] [-p s] [-s seconds] [frames (default 140)] [timeout_ms (default 1000)]
 *   -r  reopen mode for power-cycle tests: on device loss, 3 timeouts in a row
 *       or 5 frames in a row without the sync, close the handle and reopen
 *       once a second until the device is back.
 *   -d  with -r: after a sync loss, stay closed this many seconds before
 *       reopening (an immediate reopen does not recover a slipped stream;
 *       1 s does, see docs/ft4222-cleanroom-log.md).
 *   -p  with -r: after a sync loss, keep the handle open and stop reading for
 *       this many seconds instead of reopening (test only: does not recover).
 *   -s  run for this many seconds instead of a frame count.
 * Exit status: 0 if every frame was read and carried the sync, 1 otherwise
 * (with -s: 0 if frames were read, none lacked the sync and the device was
 * present at the end).
 *
 * Copyright 2026 RigControl Web contributors. SPDX-License-Identifier: Apache-2.0
 */
#if !defined(__APPLE__)
#define _POSIX_C_SOURCE 200809L
#endif

#include "ft4222-usb.h"

#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static volatile sig_atomic_t stop_requested;

static void on_signal(int sig)
{
    (void)sig;
    stop_requested = 1;
}

static double now_s(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec / 1e9;
}

static void print_hex(const char *label, const uint8_t *b, size_t n)
{
    printf("%s", label);
    for (size_t i = 0; i < n; i++) printf(" %02x", b[i]);
    printf("\n");
}

static void ts(void)
{
    struct timespec t;
    clock_gettime(CLOCK_REALTIME, &t);
    struct tm tm;
    localtime_r(&t.tv_sec, &tm);
    printf("[%02d:%02d:%02d.%03ld] ", tm.tm_hour, tm.tm_min, tm.tm_sec, t.tv_nsec / 1000000);
}

static void add_stats(struct ft4222u_stats *sum, const struct ft4222u *d)
{
    struct ft4222u_stats st;
    ft4222u_get_stats(d, &st);
    sum->frames += st.frames;
    sum->in_packets += st.in_packets;
    sum->header_only += st.header_only;
    sum->odd_headers += st.odd_headers;
    sum->discarded_bytes += st.discarded_bytes;
    if (st.odd_headers) memcpy(sum->last_odd_header, st.last_odd_header, 2);
}

/*
 * Sleep for a fractional number of seconds, keeping tv_nsec within
 * [0, 999999999] (rounding could otherwise produce 1000000000, which
 * nanosleep rejects with EINVAL). Resumes only after EINTR, and stops early
 * once a signal asked the program to stop.
 */
static void sleep_seconds(double s)
{
    if (!(s > 0)) return;
    time_t sec = (time_t)s;
    long nsec = (long)((s - (double)sec) * 1e9 + 0.5);
    if (nsec >= 1000000000L) { sec += 1; nsec -= 1000000000L; }
    if (nsec < 0) nsec = 0;
    struct timespec ts = { sec, nsec };
    while (nanosleep(&ts, &ts) != 0) {
        if (errno != EINTR || stop_requested) break;
    }
}

static void usage(const char *argv0)
{
    fprintf(stderr,
            "usage: %s [-r] [-d seconds] [-p seconds] [-s seconds] [frames] [timeout_ms]\n"
            "  -r          reopen mode: on device loss, 3 timeouts in a row or 5 frames in a\n"
            "              row without sync, close and reopen once a second (power-cycle test)\n"
            "  -d seconds  with -r: after losing sync, stay closed this long before reopening\n"
            "  -p seconds  with -r: after losing sync, keep the handle open but stop reading\n"
            "              for this long instead of reopening\n"
            "  -s seconds  stop after this many seconds instead of after N frames\n",
            argv0);
}

int main(int argc, char **argv)
{
    long frames = 140;
    int timeout_ms = 1000;
    int reopen = 0;
    double seconds = 0;
    double sync_delay = 0;
    double sync_pause = 0;
    int pos = 0;
    for (int a = 1; a < argc; a++) {
        if (strcmp(argv[a], "-r") == 0) {
            reopen = 1;
        } else if (strcmp(argv[a], "-d") == 0 && a + 1 < argc) {
            sync_delay = strtod(argv[++a], NULL);
            if (sync_delay < 0) { usage(argv[0]); return 2; }
        } else if (strcmp(argv[a], "-p") == 0 && a + 1 < argc) {
            sync_pause = strtod(argv[++a], NULL);
            if (sync_pause <= 0) { usage(argv[0]); return 2; }
        } else if (strcmp(argv[a], "-s") == 0 && a + 1 < argc) {
            seconds = strtod(argv[++a], NULL);
            if (seconds <= 0) { usage(argv[0]); return 2; }
        } else if (argv[a][0] == '-') {
            usage(argv[0]);
            return 2;
        } else if (pos == 0) {
            frames = strtol(argv[a], NULL, 10); pos++;
        } else if (pos == 1) {
            timeout_ms = (int)strtol(argv[a], NULL, 10); pos++;
        } else {
            usage(argv[0]);
            return 2;
        }
    }
    if (frames <= 0 || timeout_ms <= 0) { usage(argv[0]); return 2; }
    if (seconds > 0) frames = 0x7fffffffL;   /* time-limited instead */

    struct sigaction sa;
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = on_signal;
    sigaction(SIGINT, &sa, NULL);
    sigaction(SIGTERM, &sa, NULL);
    setvbuf(stdout, NULL, _IOLBF, 0);

    char err[256] = "";
    struct ft4222u *d = NULL;
    double t_start = now_s();
    double t_open = t_start;
    int r = ft4222u_open(&d, err, sizeof err);
    if (r != FT4222U_OK) {
        fprintf(stderr, "open failed: %s (%s)\n", ft4222u_strerror(r), err);
        return 1;
    }
    ts(); printf("opened in %.1f ms\n", (now_s() - t_open) * 1000.0);

    uint8_t info[16];
    size_t n = ft4222u_chip_info(d, 1, info, sizeof info);
    print_hex("info 0x20/0x0001:", info, n);
    n = ft4222u_chip_info(d, 0, info, sizeof info);
    print_hex("info 0x20/0x0000:", info, n);

    static const uint8_t sync[4] = { 0xff, 0x01, 0xee, 0x01 };
    static uint8_t frame[FT4222U_FRAME_SIZE];
    long ok = 0, bad_sync = 0, errors = 0, timeouts_in_row = 0, reopens = 0;
    long seg_ok = 0, bad_sync_after_reopen = 0, sync_miss_in_row = 0;
    long pauses = 0;
    int after_pause = 0;
    double t_last = 0, worst = 0, seg_t0 = 0, last_progress = t_start;
    struct ft4222u_stats sum;
    memset(&sum, 0, sizeof sum);
    int lost = 0;     /* 1 = handle closed, waiting for the device to return */
    double t_lost = 0;

    for (long i = 0; i < frames && !stop_requested; i++) {
        double t = now_s();
        if (seconds > 0 && t - t_start >= seconds) break;
        if (reopen && t - last_progress >= 10.0 && !lost) {
            ts(); printf("progress: %ld frames ok, %ld errors, %ld reopens\n", ok, errors, reopens);
            last_progress = t;
        }

        if (lost) {
            int rr = ft4222u_open(&d, err, sizeof err);
            if (rr != FT4222U_OK) {
                static char last_err[256];
                if (strcmp(last_err, err) != 0) {
                    ts(); printf("reopen failed: %s (%s); retrying every 1 s\n", ft4222u_strerror(rr), err);
                    snprintf(last_err, sizeof last_err, "%s", err);
                }
                struct timespec one = { 1, 0 };
                nanosleep(&one, NULL);
                continue;
            }
            lost = 0;
            reopens++;
            seg_ok = 0;
            ts(); printf("reopened after %.1f s without the device\n", now_s() - t_lost);
        }

        r = ft4222u_read_frame(d, frame, timeout_ms);
        t = now_s();
        if (r != FT4222U_OK) {
            errors++;
            ts(); printf("frame %ld: %s (%s)\n", i, ft4222u_strerror(r), ft4222u_last_error(d));
            if (r == FT4222U_ERR_TIMEOUT) timeouts_in_row++;
            int fatal = r == FT4222U_ERR_GONE || r == FT4222U_ERR_USB || r == FT4222U_ERR_PROTO;
            if (fatal || (reopen && timeouts_in_row >= 3)) {
                if (!reopen) break;
                add_stats(&sum, d);
                double tc = now_s();
                ft4222u_close(d);
                d = NULL;
                ts(); printf("closed handle in %.1f ms; waiting for the device\n", (now_s() - tc) * 1000.0);
                lost = 1;
                t_lost = t_last ? t_last : t;
                timeouts_in_row = 0;
            }
            continue;
        }
        timeouts_in_row = 0;
        if (ok == 0) {
            print_hex("first frame [4080..4095]:", frame + 4080, 16);
            print_hex("first frame [0..15]:", frame, 16);
        } else if (t - t_last > worst) {
            worst = t - t_last;
        }
        if (seg_ok == 0) seg_t0 = t;
        t_last = t;
        ok++;
        seg_ok++;
        if (memcmp(frame + 4092, sync, sizeof sync) != 0) {
            bad_sync++;
            if (reopens) bad_sync_after_reopen++;
            if (sync_miss_in_row++ == 0) {
                /* Where is the sync now? Report the last occurrence. */
                long at = -1;
                for (long k = FT4222U_FRAME_SIZE - 4; k >= 0; k--)
                    if (memcmp(frame + k, sync, sizeof sync) == 0) { at = k; break; }
                ts(); printf("frame %ld: no sync, bytes[4092..4095] = %02x %02x %02x %02x, "
                             "last sync at offset %ld\n",
                             i, frame[4092], frame[4093], frame[4094], frame[4095], at);
                print_hex("  frame [4080..4095]:", frame + 4080, 16);
                print_hex("  frame [0..15]:", frame, 16);
            }
            if (reopen && sync_pause > 0 && sync_miss_in_row >= 5) {
                ts(); printf("5 frames in a row without sync: pausing reads for %.2f s, handle open\n",
                             sync_pause);
                sleep_seconds(sync_pause);
                pauses++;
                after_pause = 1;
                sync_miss_in_row = 0;
            } else if (reopen && sync_miss_in_row >= 5) {
                /* Same rule as the reader: 5 frames in a row without the
                 * sync -> re-initialize the device. */
                ts(); printf("5 frames in a row without sync: reopening\n");
                add_stats(&sum, d);
                ft4222u_close(d);
                d = NULL;
                lost = 1;
                t_lost = t;
                sync_miss_in_row = 0;
                if (sync_delay > 0) {
                    ts(); printf("staying closed for %.1f s\n", sync_delay);
                    sleep_seconds(sync_delay);
                }
            }
        } else if (sync_miss_in_row) {
            ts(); printf("sync back after %ld frame(s) without it\n", sync_miss_in_row);
            sync_miss_in_row = 0;
        }
        if (after_pause) {
            ts(); printf("first frame after pause: sync %s\n",
                         memcmp(frame + 4092, sync, sizeof sync) == 0 ? "ok" : "MISSING");
            after_pause = 0;
        }
        if (reopens && seg_ok == 1) {
            ts(); printf("first frame after reopen: sync %s\n",
                         memcmp(frame + 4092, sync, sizeof sync) == 0 ? "ok" : "MISSING");
        }
    }

    if (d) {
        add_stats(&sum, d);
        ft4222u_close(d);
    }

    printf("frames: %ld ok, %ld without sync (%ld after a reopen), %ld errors, %ld reopens, "
           "%ld pauses\n", ok, bad_sync, bad_sync_after_reopen, errors, reopens, pauses);
    if (seg_ok > 1) {
        double span = t_last - seg_t0;
        printf("rate (last session): %.2f frames/s (%.1f ms/frame average)\n",
               (double)(seg_ok - 1) / span, span * 1000.0 / (double)(seg_ok - 1));
    }
    if (ok > 1) printf("worst gap between good frames: %.1f ms\n", worst * 1000.0);
    printf("IN packets: %llu, header-only: %llu, non-'02 00' headers: %llu",
           (unsigned long long)sum.in_packets, (unsigned long long)sum.header_only,
           (unsigned long long)sum.odd_headers);
    if (sum.odd_headers)
        printf(" (last %02x %02x)", sum.last_odd_header[0], sum.last_odd_header[1]);
    printf(", stale bytes discarded: %llu\n", (unsigned long long)sum.discarded_bytes);

    if (seconds > 0)
        return (ok > 0 && bad_sync == 0 && !lost) ? 0 : 1;
    return (ok == frames && bad_sync == 0 && errors == 0) ? 0 : 1;
}
