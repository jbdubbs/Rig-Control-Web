# FT4222H USB traffic for FT-710 spectrum streaming (observed)

This document records the USB traffic that FTDI's own `libft4222` sends to
the FT-710's built-in FT4222H when `ft4222-scope-reader` streams the spectrum
scope. It is written from a usbmon capture of that library driving the real
radio, and nothing else. It is the specification for the native libusb backend
in `ft4222-scope-reader.c`.

**Clean-room rule for whoever implements from this document:** work only from
this document, the libusb-1.0 API documentation and the parts of
`ft4222-scope-reader.c` that do not touch the USB protocol (frame parsing,
NDJSON output, signal handling). Do not consult other FT4222 drivers or
libraries (open-source or vendor), their source or their documentation.

Every statement below is labelled:

- **Observed**: seen directly in the capture.
- **Inferred**: concluded from the capture by matching traffic to the library
  call that produced it, with the evidence given. The reader calls the library
  one function at a time, so each burst of traffic falls between two calls.
- **Unknown**: seen, but its meaning is not established. An implementation
  should reproduce it as observed rather than guess.

## 1. How the capture was made

| Item | Value |
|---|---|
| Date | 2026-12-28 11:57 UTC |
| Radio | Yaesu FT-710, OPERATION SETTING → GENERAL → SCU-LAN10: ON |
| Host | Arch Linux, kernel 7.3.8-arch1-1, libusb 1.0.30 |
| Library under test | FTDI `libft4222.so.1.4.4.232` (x86_64), sha256 `2d4ea24277fe41013a185c46dafe70a4ddeb77853396ce93de43b4f73da67725`, from `libft4222-linux-1.4.4.232.zip` (sha256 `9e7141d252b67c74b585e85652079e801c7e820e7bf271fc0fa061ef849ceff0`; FTDI's URL, retrieved via the Wayback Machine snapshot of 2025-10-11) |
| Program | `bin/linux/ft4222-scope-reader` with `FT4222_BACKEND=libft4222`, run for 5 s, then SIGTERM |
| Tooling | `scripts/ft4222-usb-capture.sh`, `scripts/ft4222-usb-extract.py` (usbmon via `dumpcap` 5.0.0, filtered to the FT4222H only) |
| Evidence | `libft4222-20261228T115728Z.pcap`, sha256 `70c8a72f12d228690ccbf22a2f63c87522a91c79d87f5446c3cc5501fc43a661` (958 records, 7.0 s) |
| Result | 140 frames written by the reader, clean start and shutdown |

To reproduce: close RigControl Web, then run
`LIBFT4222_DIR=<folder with libft4222.so> bash scripts/ft4222-usb-capture.sh`.

The library calls the reader makes, in order (from `setup_device()` and
`cleanup()` in `ft4222-scope-reader.c`; argument values are the ones the reader
passes, named as in FTDI's public API):

1. `FT_OpenEx("FT4222 A", FT_OPEN_BY_DESCRIPTION)`
2. `FT_SetTimeouts(100, 100)`
3. `FT_SetLatencyTimer(2)`
4. `FT4222_SPIMaster_Init(ioLine = 1 (single), clock = 6 (divide by 64), cpol = 1 (idle high), cpha = 0 (leading edge), ssoMap = 0x01)`
5. `FT4222_SetClock(0)`
6. `FT_Purge(RX | TX)` (RX = 1, TX = 2)
7. repeated `FT4222_SPIMaster_SingleRead(4096 bytes, isEndTransaction = 0)`, one
   per frame (the reader does not end the SPI transaction between frames)
8. on SIGTERM: `FT4222_UnInitialize`, `FT_Close`

## 2. Device

**Observed** (`lsusb -v` at capture time):

- VID:PID `0403:601c`, bcdDevice 18.00, USB 2.0, EP0 max packet 64.
  Manufacturer string "FTDI", product string "FT4222", no serial number.
- One configuration, two interfaces, both class 255 (vendor specific), each
  with two bulk endpoints of max packet size 512:

| Interface | Bulk IN | Bulk OUT |
|---|---|---|
| 0 | `0x81` | `0x02` |
| 1 | `0x83` | `0x04` |

- All streaming used interface 0's endpoints (`0x81`, `0x02`). Interface 1's
  endpoints were never used.

## 3. Control requests

All vendor requests were to the device recipient: host-to-device `bmRequestType`
`0x40`, device-to-host `0xc0`. Every request completed with status 0.

### 3.1 Index

**Observed:** two vendor requests used `wIndex 0`: the first request (`0x00`,
value 0) and `0x05` (section 3.3). Every other vendor request used `wIndex 1`.

**Inferred:** `wIndex 1` selects the first channel ("FT4222 A"), which streams
on interface 0. The capture alone does not show why the index is 1 rather than
the interface number 0. Use 1 as observed.

### 3.2 Request `0x00` (host-to-device, no data)

**Observed** at open, in this order:

- value `0x0000`, index `0x0000`, once
- value `0x0001`, index `0x0001`, six times
- value `0x0002`, index `0x0001`, once

**Observed** for `FT_Purge(RX | TX)` (step 6): value `0x0001` six times, then
value `0x0002` once, all with index `0x0001`.

**Inferred:** value 1 purges the receive (IN) side and value 2 the transmit
(OUT) side. They are sent for a purge call whose flags are RX = 1 and TX = 2,
in that order. The library sends value 1 six times; the reason is unknown.
Reproduce the count. Value 0 at index 0 is a reset at open (**inferred**, from
its position as the first request after open).

### 3.3 Request `0x05` (device-to-host, 2 bytes): Unknown

**Observed** once at open: value `0x0000`, index `0x0000`, returned `02 00`.
Nothing later depends on it; an implementation may omit it.

### 3.4 Request `0x0a` (device-to-host, 1 byte): Unknown

**Observed** once at open: value `0x0000`, index `0x0001`, returned `02`.
Nothing later depends on it; an implementation may omit it.

### 3.5 Request `0x09` (host-to-device, no data)

**Observed:** value `0x0002`, index `0x0001`, sent between `FT_SetTimeouts`
and `FT4222_SPIMaster_Init`.

**Inferred:** sets the latency timer; the value is the latency in
milliseconds. It is the only vendor request between the open sequence and the
SPI setup, the call was `FT_SetLatencyTimer(2)`, and the value is 2.
`FT_SetTimeouts` produced no vendor request (it is a host-side setting).

### 3.6 Request `0x20` (device-to-host): information reads

**Observed** at the start of `FT4222_SPIMaster_Init`, in this order, all index
`0x0001`:

| Value | Length | Returned |
|---|---|---|
| `0x0001` | 13 | `00 01 00 02 04 00 03 03 01 01 ff 3e d0` |
| `0x0000` | 12 | `42 22 04 00 01 00 00 00 01 04 06 00` |
| `0x06b1` | 1 | `00` |
| `0x0004` | 1 | `00` |

**Unknown:** the meaning of these fields. The first four bytes of the
`0x0000` reply, `42 22 04 00`, read as `0x42220400` big-endian, which
resembles the part number. The library makes no visible decision from these
replies in this capture (it sends the same configuration whatever they
contain), so an implementation may read `0x0000` and `0x0001` for logging and
skip the others.

### 3.7 Request `0x21` (host-to-device, no data): configuration

**Observed:** the low byte of `wValue` selects a setting and the high byte
carries its argument. Index is always `0x0001`.

Sequence for `FT4222_SPIMaster_Init(1, 6, 1, 0, 0x01)`, in this order:

| # | wValue | Low byte | High byte | Probable argument (strength: see below) |
|---|---|---|---|---|
| 1 | `0x0049` | `0x49` | 0 | none (**unknown**) |
| 2 | `0x0142` | `0x42` | 1 | ioLine = 1 (single I/O) |
| 3 | `0x0644` | `0x44` | 6 | clock = 6 (divide by 64) |
| 4 | `0x0145` | `0x45` | 1 | cpol = 1 (clock idles high) |
| 5 | `0x0046` | `0x46` | 0 | cpha = 0 (leading edge) |
| 6 | `0x0043` | `0x43` | 0 | none (**unknown**; sent as 0) |
| 7 | `0x0148` | `0x48` | 1 | ssoMap = 0x01 (chip select 0) |
| 8 | `0x0305` | `0x05` | 3 | none |

Then, for `FT4222_SetClock(0)`:

| 9 | `0x0004` | `0x04` | 0 | clock = 0 |

**Inferred**, with evidence of different strength:

- `0x44` = SPI clock divider. **Firm:** 6 is the only argument with that value,
  and it appears on `0x44` alone.
- `0x42` = SPI I/O lines, `0x45` = clock idle level (cpol), `0x46` = capture
  edge (cpha), `0x48` = chip-select mask. **Provisional:** their values match
  (1, 1, 0, 1), but values 1 and 0 each appear on several requests, so the
  values alone do not pick out which request carries which argument. The
  mapping rests on the requests being sent in the same order as the
  function's parameters (ioLine, clock, cpol, cpha, ssoMap), which `0x44`
  confirms for the clock. `0x46` and `0x43` both carry 0, so in this capture
  either could be cpha.
- `0x05` with 3 puts the chip into the mode this call sets up (SPI master).
  **Provisional:** it carries no argument of the call; the conclusion rests on
  it being the last request of `FT4222_SPIMaster_Init`, after all SPI
  settings.
- `0x04` = system clock selection, argument 0 = the 60 MHz system clock (in
  FTDI's public `libft4222.h`, `SYS_CLK_60 = 0`). **Firm for the value,
  provisional for the name:** it is the only configuration request sent for
  `FT4222_SetClock(0)`, the next call after `FT4222_SPIMaster_Init`. With
  divider 64 this gives a 937.5 kHz SPI clock, which matches the measured
  frame period (section 4).

The provisional names do not affect an implementation that sends the exact
values in section 6 in the exact order. Confirming them needs a second capture
in which `FT4222_SPIMaster_Init` is called with different arguments (for
example cpol 0, cpha 1, chip select 1); that is an open item, not done here.

**Unknown:** `0x49` and `0x43`, both sent with 0 (`0x43` could instead be
cpha, as above). Reproduce them as observed, in the same position.

**Observed:** the order is SPI settings first, then mode (`0x05`), then system
clock (`0x04`). Keep this order.

### 3.8 Standard requests

**Observed:** besides the vendor requests, the library read the string
descriptors repeatedly: GET_DESCRIPTOR string 0 (language list, returned
`0x0409`) then string 2 (product, "FT4222") in language `0x0409`, six times in
all, before several of the calls in section 1. This is how open-by-description
finds "FT4222 A". An implementation that opens by VID:PID does not need it.

## 4. Streaming (bulk)

**Observed**, for every frame (141 frames in the capture, every 35.5 ms median):

- The host sends one bulk OUT transfer of exactly 4096 bytes on `0x02`, every
  byte `0xff`.
- The host keeps bulk IN transfers of 4096 bytes queued on `0x81` (at most 4
  in flight). The library queued its first four straight after the open
  sequence, before the latency request and the SPI configuration; they
  completed with 2-byte, header-only data until streaming began. For each frame, completions arrive as one transfer of 4096 bytes
  and one of 18 bytes.
- Every 512-byte packet received on `0x81` starts with the two bytes `02 00`
  (1,275 of 1,275 packets in the capture), followed by up to 510 data bytes.
  A transfer's data is the concatenation of its packets, each with its first
  two bytes removed. Completions of exactly 2 bytes (header only, no data)
  occur at start-up; they carry no data.
- With headers removed, each frame's IN data is exactly 4096 bytes
  (8 × 510 + 16), and all 141 frames end with `ff 01 ee 01` at byte offset
  4092 (the FT-710 frame sync).

**Inferred:** the SPI master clocks in one byte from the radio for each byte
the host sends; the 4096 `0xff` bytes drive a 4096-byte read. The `02 00`
prefix is a status header that the chip adds to every IN packet, including
packets with no data.

**Timing check:** 4096 bytes × 8 bits at 937.5 kHz = 34.95 ms, against
35.5 ms measured per frame, about 28 frames per second.

## 5. Shutdown

**Observed:** after SIGTERM, `FT4222_UnInitialize` and `FT_Close` sent **no**
control requests. The only traffic was the queued bulk IN transfers ending
with status -2 (cancelled by the host). Interface release and closing are
host-side and do not appear in usbmon.

**Note for the implementation:** reproducing FTDI exactly means sending
nothing at shutdown. If the implementation adds anything (for example to leave
the chip idle before releasing it), list it under section 7 as a deliberate
difference with its reason.

## 6. Start-up summary (the sequence to implement)

1. Open `0403:601c`, claim interface 0.
2. `0x00` value 0 index 0.
3. `0x00` value 1 index 1 (six times), then `0x00` value 2 index 1.
4. `0x09` value 2 index 1 (latency 2 ms).
5. Optional: `0x20` reads (value `0x0001` and `0x0000`, index 1) for logging.
6. `0x21` index 1 with values `0x0049`, `0x0142`, `0x0644`, `0x0145`,
   `0x0046`, `0x0043`, `0x0148`, `0x0305`, then `0x0004`.
7. `0x00` value 1 index 1 (six times), then `0x00` value 2 index 1.
8. Queue bulk IN on `0x81`; per frame send 4096 × `0xff` on `0x02`, strip the
   2-byte header from each 512-byte IN packet, and collect 4096 data bytes.

Requests `0x05` and `0x0a`, and the `0x20` reads with values `0x06b1` and
`0x0004`, are not in this list: section 3 explains why each may be omitted.

## 7. Comparison with the earlier libusb backend

A second capture (`libusb-20261228T115742Z.pcap`, sha256
`60ca02d5d2406d414da344818ae696a2791ed1b19ebbdcc0daecaae748087471`) recorded
the libusb backend that PR #141 first proposed, written without a capture. It
streamed correctly (139 frames, same `0xff` OUT data and `02 00` headers) but
differed from FTDI as follows. The rewrite should match sections 3 to 6
instead, or record a reason for any difference it keeps:

- also sent the purge sequence with index 2, which FTDI never uses;
- sent `0x21` value `0x004a` after `0x0049`, which FTDI does not send;
- sent the system clock (`0x0004`) before the mode (`0x0305`);
- skipped `0x05`, `0x0a` and two of the `0x20` reads, and read `0x0000` before
  `0x0001`;
- queued 2048-byte IN transfers instead of 4096;
- at shutdown sent `0x0049`, `0x004a`, `0x0005` and the purge sequence, where
  FTDI sends nothing.
