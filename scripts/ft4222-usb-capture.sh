#!/usr/bin/env bash
# Record the USB traffic between a host library and the FT-710's FT4222H
# (0403:601c) while ft4222-scope-reader opens the device, configures SPI,
# streams frames for a few seconds and shuts down.
#
# Purpose: an independent, first-hand record of the FT4222H vendor protocol,
# taken from FTDI's own libft4222 driving real hardware, so that the libusb
# backend can be specified from observed traffic alone.
#
# Usage (as your normal user; sudo is used only for usbmon and dumpcap):
#   bash scripts/ft4222-usb-capture.sh                    # FTDI libft4222 (default)
#   BACKEND=libusb bash scripts/ft4222-usb-capture.sh     # our libusb backend, for comparison
#
# Environment:
#   BACKEND   libft4222 (default) | libusb   passed to the reader as FT4222_BACKEND
#   RUN_SECS  how long the reader streams before SIGTERM (default 5)
#   READER    reader binary (default bin/linux/ft4222-scope-reader)
#   OUT       output directory (default captures/ft4222, gitignored)
#   KEEP_RAW  1 keeps the unfiltered whole-bus capture (default: deleted)
#   LIBFT4222_DIR  folder holding libft4222.so, for a copy that is not installed
#             system-wide (e.g. unpacked from FTDI's zip; the x86_64 build is
#             self-contained and needs no libftd2xx)
#
# Privacy: usbmon records the WHOLE USB bus, including any keyboard, mouse or
# audio device on it. Only the filtered file, which holds the FT4222H's
# packets alone, is kept unless KEEP_RAW=1. Never commit or share a raw file.
#
# Needs: wireshark-cli (dumpcap), python3, and for BACKEND=libft4222 either the
# AUR package libft4222 or LIBFT4222_DIR pointing at an unpacked copy. Close RigControl Web first so nothing else
# holds the device.
set -euo pipefail

cd "$(dirname "$0")/.."
BACKEND=${BACKEND:-libft4222}
RUN_SECS=${RUN_SECS:-5}
READER=${READER:-bin/linux/ft4222-scope-reader}
OUT=${OUT:-captures/ft4222}
KEEP_RAW=${KEEP_RAW:-0}
LIBFT4222_DIR=${LIBFT4222_DIR:-}

die() { echo "error: $*" >&2; exit 1; }

case "$BACKEND" in libft4222|libusb) ;; *) die "BACKEND must be libft4222 or libusb";; esac
command -v dumpcap >/dev/null || die "dumpcap not found (install wireshark-cli)"
[ -x "$READER" ] || die "reader not found or not executable: $READER"
if [ -n "$LIBFT4222_DIR" ]; then
  [ -e "$LIBFT4222_DIR/libft4222.so" ] || die "no libft4222.so in LIBFT4222_DIR=$LIBFT4222_DIR"
  export LD_LIBRARY_PATH="$LIBFT4222_DIR${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
elif [ "$BACKEND" = libft4222 ] && ! ldconfig -p | grep -q 'libft4222\.so'; then
  die "libft4222 not found: install it, or set LIBFT4222_DIR to an unpacked copy"
fi
if pgrep -f ft4222-scope-reader >/dev/null; then
  die "an ft4222-scope-reader is already running; stop RigControl Web first"
fi

line=$(lsusb -d 0403:601c) || die "FT4222H (0403:601c) not found; is the FT-710 on with SCU-LAN10 ON?"
bus=$((10#$(awk '{print $2}' <<<"$line")))
dev=$((10#$(awk '{print $4}' <<<"$line" | tr -d :)))
echo "FT4222H at bus $bus device $dev"

mkdir -p "$OUT"
stamp=$(date -u +%Y%m%dT%H%M%SZ)
base="$OUT/$BACKEND-$stamp"
raw="$base.raw-bus$bus.pcap"

echo "sudo is needed to load usbmon and read /dev/usbmon$bus"
sudo -v
sudo modprobe usbmon

{
  echo "date_utc=$stamp"
  echo "backend=$BACKEND"
  echo "bus=$bus device=$dev"
  echo "reader=$READER sha256=$(sha256sum "$READER" | cut -d' ' -f1)"
  echo "kernel=$(uname -r)"
  echo "dumpcap=$(dumpcap --version 2>/dev/null | head -1)"
  pacman -Q libft4222 libftd2xx libusb 2>/dev/null | sed 's/^/package=/' || true
  if [ -n "$LIBFT4222_DIR" ]; then
    lib=$(readlink -f "$LIBFT4222_DIR/libft4222.so")
    echo "libft4222=$lib sha256=$(sha256sum "$lib" | cut -d' ' -f1)"
  fi
} > "$base.meta.txt"
lsusb -v -d 0403:601c > "$base.descriptors.txt" 2>&1 || true

# Classic pcap (-F pcap), which ft4222-usb-extract.py parses directly.
# dumpcap writes to stdout and this (non-root) shell writes the file, so the
# file is the user's and root never needs write access to the output folder.
# Autostop after the reader has had time to start, stream and shut down.
sudo dumpcap -q -F pcap -i "usbmon$bus" -a "duration:$((RUN_SECS + 5))" -w - > "$raw" &
cap_pid=$!
sleep 2

echo "running reader with FT4222_BACKEND=$BACKEND for ${RUN_SECS}s"
set +e
FT4222_BACKEND=$BACKEND timeout -s TERM "$RUN_SECS" "$READER" \
  > "$base.frames.ndjson" 2> "$base.reader.log"
rc=$?
set -e
echo "reader exit status $rc (124 = stopped by timeout, expected)"

wait "$cap_pid" || true
[ -s "$raw" ] || die "capture is empty: $raw (see dumpcap messages above)"

python3 -I scripts/ft4222-usb-extract.py filter "$raw" "$bus" "$dev" "$base.pcap"
if [ "$KEEP_RAW" = 1 ]; then
  echo "kept unfiltered whole-bus capture: $raw (do not share)"
else
  rm -f "$raw"
fi

python3 -I scripts/ft4222-usb-extract.py report "$base.pcap" > "$base.report.txt"
echo
echo "frames written: $(grep -c '"wf1"' "$base.frames.ndjson" || true)"
echo "outputs:"
ls -1 "$base".*
