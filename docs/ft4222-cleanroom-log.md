# FT4222H libusb backend: clean-room implementation log

Implementer: a Claude Code session (Claude Opus 5.5) started for this task only,
working in the `claude/ft4222-cleanroom-cded0a` worktree. It had not seen the
existing libusb backend in `ft4222-scope-reader.c`, commit `5606b39`, or any
FT4222 driver or library source, before or during this work.

Files written: `ft4222-usb.h`, `ft4222-usb.c`, `tools/ft4222-usb-probe.c`, this
log. Nothing else in the repository was changed.

## 2026-12-28: sources consulted

| Source | What it was used for |
|---|---|
| `docs/ft4222-usb-protocol.md` (the spec) | The whole protocol: endpoints, every vendor request and its order, bulk streaming, packet headers, shutdown. |
| `captures/ft4222/libft4222-20261228T115728Z.report.txt` (main checkout) | The ordered control-transfer table and the bulk timeline, to check the spec's sequence and see what FTDI did around the requests the spec marks optional. |
| `captures/ft4222/libft4222-20261228T115728Z.pcap`, read with `tshark -T fields` (frame number, time, URB type, transfer type, endpoint, URB length, data length, status) for its first 140 records | Exact submit/complete ordering of the bulk transfers: when the IN transfers were queued, how OUT and IN overlap per frame, header-only completions at start-up. |
| `captures/ft4222/libft4222-20261228T115728Z.descriptors.txt` | Endpoint addresses and the 512-byte max packet size (same as spec 2). |
| `captures/ft4222/libft4222-20261228T115728Z.meta.txt`, `.reader.log` | Context only (library version, the run's first-frame sync bytes). |
| `/usr/include/libusb-1.0/libusb.h` (libusb 1.0.30, Arch package) | Public API: function signatures, the `struct libusb_transfer` and `struct libusb_device_descriptor` layouts, transfer status and error code values, mirrored in `ft4222-usb.c` so that no libusb header is needed at build time. A scratch test (not committed) compiled `ft4222-usb.c` together with this header and `_Static_assert`ed that every mirrored offset, size and constant matches. |
| General C/POSIX knowledge | `dlopen`/`dlsym`, `clock_gettime`, signal handling in the probe. |

Not consulted at all: FTDI's datasheet, AN_329 and `LibFT4222.h` (allowed, but
not needed: the spec already gives the names, and naming does not change the
bytes sent); any web page; any other `captures/ft4222/` file. The directory
listing of `captures/ft4222/` was filtered to `libft4222-*` names before it
was shown, so no `libusb-*` file was opened. The extra `libft4222-*` runs
(`130359Z`, `130456Z`, `132346Z`) and the `.frames.ndjson` files were seen
only as names in that listing.

Background the session received automatically, recorded for completeness:
the project `CLAUDE.md` (loaded into every session in this repository)
describes `ft4222-scope-reader.c` in prose: the frame format, sync pattern,
the libft4222 call arguments and that a libusb backend exists. It contains no
USB-protocol detail beyond what the spec states, and no code. The user's
auto-memory index line "libusb backend came from flashprog; plan is a real
capture and a clean-room rewrite" was also in context. It names the origin
of the tainted code, but contains no code or protocol detail. The memory
file it points to was not opened.

Deviation from the spec's own clean-room note: the spec allows reading the
non-USB parts of `ft4222-scope-reader.c`; the task brief for this session
forbids opening that file at all. The stricter rule was followed, so the
module's interface was designed from the brief, not from the reader.

## What the capture showed beyond the spec text

These are observations made directly from the pcap; they agree with the spec
and add detail to it:

- The four 4096-byte IN transfers were submitted at 1.96804 s, after
  request `0x0a` and a string-descriptor read, before the latency request
  `0x09`. Until streaming, each completed with 2 bytes (`02 00`) about every
  2 ms (records 44, 47, 58, 74, 90), the same as the 2 ms latency value.
- Each frame: the 4096-byte OUT is submitted right after the previous
  frame's last IN completion. The OUT completes about 26 ms later (the chip
  accepts OUT data only as fast as it clocks SPI), the 4096-byte IN
  completes about 9 ms after that, and the 18-byte IN completes about 0.1 ms
  later. The library resubmits each IN transfer as it completes, keeping 4
  queued. So IN must stay queued while the OUT is in flight: the module uses
  libusb's asynchronous API, not one blocking write followed by a read.
- No IN data other than 2-byte header-only packets arrived before the first
  OUT.

## Judgement calls

1. **Interface:** `ft4222u_open(&d, err, errlen)` returns an `int` status and
   takes the handle as an out-parameter, as the brief asked. Added beyond the
   brief: `ft4222u_last_error()`, `ft4222u_get_stats()`,
   `ft4222u_chip_info()` (raw `0x20` replies, for logging as spec 3.6
   suggests) and `ft4222u_strerror()`. A separate error code,
   `FT4222U_ERR_GONE`, marks an unplugged or powered-off device, because
   the reader restarts on that and the radio's power control turns the
   device off and on.
2. **Optional requests replayed.** Spec 6 says `0x05`, `0x0a` and the `0x20`
   reads `0x06b1`/`0x0004` may be omitted. The brief says to replay exactly
   what the capture shows where the spec says Unknown, so all of them are
   sent, in their captured positions (`0x05`, `0x0a` after the first purge;
   the four `0x20` reads after the latency request). Their replies are not
   checked. A failure of any of them fails the open, as for every other
   request: FTDI's run got status 0 for all of them, so a failure means
   something is wrong.
3. **String descriptor reads not replayed** (spec 3.8: they implement
   open-by-description; this module opens by VID:PID).
4. **Device selection:** the module walks libusb's device list and opens the
   first `0403:601c`, instead of `libusb_open_device_with_vid_pid()`, so
   that an access-denied error can be reported as such (needs a udev rule)
   rather than as "not found". It does not try a second device if the first
   cannot be opened.
5. **Kernel driver:** `libusb_set_auto_detach_kernel_driver(handle, 1)` is
   called if the symbol exists, before claiming interface 0. usbmon cannot
   show driver binding, so this is not from the capture; it is harmless when
   no kernel driver is bound, and its error (unsupported on macOS) is
   ignored.
6. **Only interface 0 is claimed** (spec 6 step 1). Whether FTDI's library
   also claimed interface 1 cannot be seen in usbmon (see gaps).
7. **When the IN transfers are queued.** FTDI queued them before the latency
   request; spec 6 puts the queueing in step 8, after the final purge. The
   module follows the spec's list, after the final purge. The device sees
   the IN polling either way. Until the first OUT the only completions are
   header-only packets, which carry no data. If the hardware test shows any
   difference this is the first thing to move.
8. **Packet size** is read with `libusb_get_max_packet_size(dev, 0x81)`,
   falling back to the observed 512 if that fails. On the observed
   high-speed link it is 512, as in the spec. Reading it keeps the header
   stripping correct if the device ever enumerates at full speed (64-byte
   packets), which the capture cannot show.
9. **Header check:** packets whose header is not `02 00` are counted
   (`odd_headers`, last value kept) but their data is kept, since the
   header's meaning is Unknown (spec 4) and it was always `02 00` in the
   capture. A packet shorter than 2 bytes, which cannot hold a header, is a
   protocol error.
10. **Stale data:** any data bytes already buffered when a frame starts are
    discarded and counted (`discarded_bytes`). The reasoning, from spec 4
    (Inferred): the SPI master clocks only while OUT data is supplied, so
    such bytes can only come from an earlier, abandoned frame. FTDI's
    `FT_Purge` may also discard host-side buffered data, but that cannot be
    seen in usbmon. The module's purges happen before the IN stream starts,
    so they have nothing on the host side to discard.
11. **Frame completion:** a frame is done when the OUT transfer has completed
    and at least 4096 data bytes have arrived. Surplus beyond 4096 was never
    observed; it is kept until the next frame starts and then discarded as
    stale.
12. **Timeouts and recovery** are not in the capture (none happened). After a
    timed-out frame the handle is marked dirty. The next read first waits up
    to 1 s for the outstanding OUT, cancels it if it is still pending, then
    runs the event loop for 50 ms (25 latency periods) and discards
    everything received. IN transfers are submitted without a timeout. The
    OUT transfer's timeout is the frame timeout. Control requests use a
    1000 ms timeout (not visible in usbmon; chosen as generous).
13. **Shutdown** sends no control requests (spec 5, matching FTDI). It
    cancels in-flight transfers, waits up to 2 s for libusb to return them,
    then frees the transfers, releases interface 0, closes the handle, ends
    the libusb context and `dlclose`s the library. If a transfer never comes
    back, everything is deliberately leaked instead of freed, because
    freeing an in-flight transfer is undefined behaviour in libusb.
14. **The SPI transaction is never ended** between frames, matching the
    reader's `isEndTransaction = 0`. The capture shows no USB traffic tied
    to that flag, so there is nothing to send.
15. **Loading libusb:** `libusb-1.0.so.0` on Linux; on macOS
    `libusb-1.0.0.dylib`, then the Homebrew (`/opt/homebrew/lib`,
    `/usr/local/lib`) and MacPorts (`/opt/local/lib`) paths, because
    `dlopen` does not search those by default. Only symbols present since
    libusb 1.0.16 are required. `libusb_init` is used (rather than the 1.0.27+
    `libusb_init_context`) so that older libusb builds still load. Each
    handle has its own libusb context, so it does not disturb other libusb
    users in the process.
16. **Windows:** the module compiles there but every call returns
    `FT4222U_ERR_NOLIB`. The brief names only the Linux/macOS library files,
    and the reader uses FTDI's libft4222 on Windows.
17. **Thread safety:** none. One handle, one thread, as the reader uses it.

## Where the spec is ambiguous or silent (gaps)

1. **Interface claiming and kernel drivers** are invisible to usbmon. The
   spec says "claim interface 0"; whether FTDI also claims interface 1, or
   detaches anything, is unknown.
2. **Spec 6 step 8 vs spec 4 on when to queue the IN transfers** (spec 4:
   FTDI queued them before the latency request; spec 6: after the last
   purge). See judgement call 7.
3. **Host-side purge semantics.** Whether `FT_Purge` also drops data
   already received by the host is not observable. See judgement call 10.
4. **Error, timeout and disconnect behaviour** is outside the capture: what
   the chip does if the OUT stalls, whether a re-init is needed after a
   timeout, and what happens on radio power-off. Judgement call 12 is a
   guess and needs a hardware test (pull the cable or power the radio off
   during streaming).
5. **The meaning of the `02 00` header** (spec 4, Unknown). If its bits carry
   status (for example an overrun flag), the module does not act on them.
   It only counts deviations.
6. **Why index 1 rather than 0** for most requests, and **why purge RX six
   times** (spec 3.1, 3.2): replayed as observed, reason unknown.
7. **Provisional names in spec 3.7** (`0x42`, `0x45`, `0x46`, `0x48`, `0x05`)
   and the unknown `0x49`/`0x43`. They have no effect here, because the
   values are replayed in order, but the module cannot be configured for any
   other SPI mode until the spec's suggested second capture confirms the
   mapping.
8. **Packet size at full speed** (judgement call 8): the capture only shows
   a high-speed link.
9. **Frame count wording:** spec 1 says the reader wrote 140 frames, spec 4
   counts 141 frames of traffic. Presumably the last frame was on the wire
   when SIGTERM arrived and was never written out. This does not affect the
   implementation.
10. **End of transaction:** what `isEndTransaction = 1` would send (if
    anything) is not in the capture; the module never needs it.

## Testing so far (2026-12-28)

- `gcc -Wall -Wextra -Werror -O2 -I. -o ft4222-usb-probe tools/ft4222-usb-probe.c ft4222-usb.c`:
  clean (gcc 16). Also clean with clang and with gcc `-std=c11 -pedantic`.
  `nm -D`/`ldd`: the binary has no libusb dependency (libc only).
- ABI check (scratch, not committed): `ft4222-usb.c` built against the real
  `libusb.h` with `_Static_assert`s on every mirrored struct offset, struct
  size, status and error constant: all match libusb 1.0.30.
- Header stripping (scratch, not committed): a synthetic frame shaped like
  the capture (one 4096-byte transfer of 8 × 512-byte packets plus an
  18-byte transfer, each packet prefixed `02 00`), plus a header-only
  packet, yields exactly the 4096 payload bytes in order. A 1-byte packet is
  rejected as a protocol error.
- No-libusb path: the probe linked with a stub `dlopen` that always fails
  reports "libusb-1.0 not available" and exits cleanly, which also
  exercises `ft4222u_close()` after a partial open.
- `npm run lint` / `npm test`: **not run.** This worktree has no
  `node_modules`, and `npm ci` was refused by the local npm configuration
  (`EALLOWGIT`: it will not fetch the git-sourced `naudiodon` dependency).
  The change adds only C files and Markdown, which neither command reads.
- **Hardware test (2026-12-28, with the user's go-ahead):** the real FT-710
  (SCU-LAN10: ON) on this machine (Arch Linux, kernel 7.3.8, libusb 1.0.30).
  Before the run, `fuser` showed nothing else had the device open.
  `ft4222-usb-probe 140`: opened in 27.5 ms, 140 of 140 frames, sync
  `ff 01 ee 01` at offset 4092 in every frame, 0 errors, **28.20 frames/s
  (35.5 ms per frame, the same as FTDI's 35.5 ms median)**, 1260 IN packets
  (9 per frame, as in the capture), 0 header-only, 0 non-`02 00` headers,
  0 stale bytes discarded. The `0x20` replies matched the capture byte for
  byte (`00 01 00 02 04 00 03 03 01 01 ff 3e d0` and
  `42 22 04 00 01 00 00 00 01 04 06 00`). Two more back-to-back runs of
  30 frames each (close, then open again) behaved the same, so close leaves
  the chip reusable.
  - Header-only packets: 0 here, while FTDI's run had some at start-up.
    Expected from judgement call 7: the IN transfers are queued after the
    final purge, just before the first OUT, so there is no idle time for the
    2 ms latency timer to fire in.
  - Not tested on hardware: timeout recovery and macOS.

## Long runs: sync slips and power-off (2026-12-28, user's go-ahead)

Same machine and radio, radio idle on its screensaver unless stated. All
runs used `tools/ft4222-usb-probe -r` (reopen mode) with the options below.
Raw logs were kept in the session scratchpad only.

**Sync slips happen on their own.** With the radio on and untouched, the
sync drops out of place about every 30 s to 5 min: 15 slips in about
50 minutes of streaming, with one 400 s run that had none. When it happens,
every frame keeps arriving at 28.2 frames/s with no USB error, no unusual
packet header and no byte discarded by the module, but the frame tail reads
`... 01 ff 01 ee` instead of `... ff 01 ee 01` and the frame starts with an
extra `ff`. In other words, the radio's data now starts one byte later in
each 4096-byte transfer. The slip stays until something is done about it.
Because the tail pattern repeats every 4 bytes, the probe's "last sync at
offset 4089" output reads like 3 bytes early; it is 1 byte late.

What fixes it (5 frames in a row without the sync, then):

| Action | Slips | Recovered |
|---|---|---|
| close and reopen at once (about 30 ms gap), as the reader's "5 bad frames → re-initialize" rule does | 1 (296 reopens) | 0: every reopen came back slipped |
| keep the handle open, stop reading for 1 s (`-p 1`) | 1 | 0, and worse: after the first pause, the tail read `ff 80 f7 00` (the pattern shifted by one **bit**) and stayed that way through 588 more pauses |
| close, wait 1 s, reopen (`-d 1`, 900 s run) | 8 | 8 |
| close, wait 5 s, reopen (`-d 5`, 400 s run) | 3 | 3 |

So recovery needs the device closed (the open sequence resets the chip,
spec section 3) **and** a gap somewhere between about 30 ms and 1 s before
reopening. The exact threshold was not measured. Both slip forms (8 bits and
1 bit) look like the radio's SPI shift register getting out of step with the
clock. Why that happens, and whether FTDI's own library sees the same, is
unknown: the FTDI capture is only 140 frames (5 s), too short to show it.
Nothing in the spec or capture explains it, so no module behaviour was
changed. The comparison below shows FTDI's own library slips too. The module reports frames as read, and the sync check, with the
close/wait/reopen recovery, belongs to the caller. **Recommendation for the
wiring session:** on 5 frames in a row without the sync, close, wait at
least 1 s, then reopen. An immediate re-initialize does not recover.

**Power-off (radio power button, 13:31-13:32):** the earlier note that the
FT4222H stays on USB while the radio is off was wrong. It came from runs in
which the radio was never actually power-cycled. With the radio switched
off, the next bulk IN failed with transfer status 1 (`LIBUSB_TRANSFER_ERROR`,
reported as `FT4222U_ERR_USB`, not `FT4222U_ERR_GONE`), the handle closed in
0.4 ms, a reopen 20 ms later failed with `LIBUSB_ERROR_IO`, and from then on
the device was absent from USB. After power-on, the kernel re-enumerated it
and the probe reopened on its first try, 23.4 s after losing it, with the
first frame in sync. A caller should therefore treat any `ERR_USB` from
`ft4222u_read_frame()` the same as `ERR_GONE`: close, then retry
`ft4222u_open()` about once a second.

## Slip rate: old reader vs. FTDI's library vs. this module (2026-12-28)

At the user's request, the existing compiled `bin/linux/ft4222-scope-reader`
(built 2026-12-28 08:56) was **run** to compare slip rates. Only its runtime
output (stderr, and its NDJSON stdout) was read; its source, and the
commit that added the libusb backend, were not opened. It was run for 900 s
each way, back to back, with the radio idle and untouched:

- `FT4222_BACKEND=libft4222`, with FTDI's `libft4222.so.1.4.4.232`, the
  same file as in the capture (`sha256 2d4ea242...7725`, matches
  `libft4222-20261228T115728Z.meta.txt`), via `LD_LIBRARY_PATH`.
- `FT4222_BACKEND=libusb`, the old (tainted) libusb backend.

| Run (900 s each) | Slips in 15 min |
|---|---|
| old reader + FTDI libft4222 | 5 (at 1:45, 5:48, 8:21, 8:55, 13:39) |
| old reader + old libusb backend | 5, plus one at start-up (its first frame after init read all zeros) |
| this module (`probe -r -d 1`) | 8 |

So **the slips are not caused by this module**: FTDI's own library has
them at a similar rate. 8 against 5 in one 15-minute run each is not enough
to say this module slips more often; a longer side-by-side would be needed
to tell.

How the old reader recovers, as its stderr shows: on a sync loss it prints
"Sync lost; scanning for frame boundary", rejects a few candidates by their
metadata, and then "Resync #N: alignment confirmed after 20481 bytes"
(5 × 4096 + 1). It does not re-initialize the device, and each slip needed
exactly one resync. That is, it re-frames the byte stream in software,
about 1 s after the slip, and the result holds until the next slip. That
suggests the stream stays contiguous across a slip, shifted by one byte. It
does not quite match this module's byte dumps: after a slip, frame[0] is
`ff`, but the last byte of an aligned frame is `01`. Exactly how the reader
re-frames was not looked into: it is in the reader's source, which this
side of the clean room must not read. **For the wiring session:** the
reader's software resync looks like the better recovery, since it needs no
close and no gap and loses about 1 s of frames. It should work on top of
`ft4222u_read_frame()` as long as no bytes are dropped between calls
(stale bytes discarded = 0 in every run here), with close + wait 1 s +
reopen as the fallback, which measured 8 of 8.

The probe's own "wf1 starts 00" counter in the comparison script fired
5 times (FTDI) and once (old libusb), never at a resync time. It is not a
slip indicator; ignore it.

## 2026-12-28: review-d071c8460a notes (GREEN, five P3)

The reviewer worked under the same clean-room limits. All five notes were
accepted; no new sources were consulted.

1. **`ft4222u_read_frame()` waited out the timeout after a failed OUT.**
   When the bulk OUT ended with an error status while bulk IN stayed
   healthy, the loop kept pumping header-only IN packets until the deadline
   before returning `FT4222U_ERR_USB`. The loop now ends as soon as the OUT
   has finished with any status other than completed. Test: fake libusb
   functions (OUT completes with STALL, IN delivers header-only packets)
   now return `ERR_USB` after one pump, in 3 ms against a 2000 ms timeout;
   the same test against the previous commit blocks until the timeout.
2. **`ft4222u_last_error()` read "no FT4222H ... found" after a successful
   open.** `find_and_open()` filled in that message before searching. It is
   now set only when the search ends with nothing found. Test: fake device
   list, matching device: open OK, error text empty; no matching device:
   `ERR_NODEV` with the message.
3. **Strict aliasing on `dlsym()` results.** Storing through
   `*(void **)&fnptr` accessed a function-pointer object through another
   type (C11 6.5p7). The `void *` is now `memcpy`'d into the function
   pointer (POSIX guarantees the representations match). Also clean with
   `-fstrict-aliasing -Wstrict-aliasing=1`.
4. **A failed IN resubmit was reported as "transfer status -4".** The
   resubmit result is a libusb error code, not a transfer status; it is now
   formatted with `lu_err()` ("resubmitting bulk IN failed:
   LIBUSB_ERROR_NO_DEVICE"). Mapping to `ERR_GONE`/`ERR_USB` is unchanged.
5. **Probe: fractional sleeps could pass `tv_nsec` = 1000000000.**
   `nanosleep()` then fails with `EINVAL` and the old loop spun. A new
   `sleep_seconds()` rounds, carries a full second into `tv_sec`, clamps to
   [0, 999999999], and resumes only after `EINTR` (stopping early on
   Ctrl-C). Tested with 0.9999999999, 1.9999999996, 1e-10 and 0.25 s.

Rebuilt clean with gcc 16 and clang, `-Wall -Wextra -Werror -O2`, both also
with `-std=c11 -pedantic`; still no libusb link dependency. Offline checks
rerun and passing: ABI `_Static_assert`s against libusb 1.0.30, header
stripping, and the no-libusb path under valgrind (exit 1, no errors). The
fake-libusb tests stayed in the session scratchpad: committing them would
need a place in the C test harness, and the reader's test file is off
limits to this side of the clean room. No radio test was needed or run.
