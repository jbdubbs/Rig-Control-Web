#!/usr/bin/env python3
"""Filter and summarize a Linux usbmon capture of the FT4222H (0403:601c).

Used by scripts/ft4222-usb-capture.sh. Reads classic pcap files with the
Linux usbmon link types (189: 48-byte header, 220: 64-byte "mmapped" header)
directly, so the report depends only on the kernel's usbmon record format,
not on any protocol decoder.

  ft4222-usb-extract.py filter IN.pcap BUS DEV OUT.pcap
      Keep only the records for one USB device (drops every other device on
      the bus, e.g. keyboards and audio).
  ft4222-usb-extract.py report IN.pcap [--max-packet N]
      Print every control transfer in full, then the bulk traffic in order,
      with consecutive bulk transfers on one endpoint collapsed into runs.

The report records what was observed on the wire. It does not interpret
request meanings; that belongs in the protocol write-up.
"""
import struct
import sys
from collections import Counter, OrderedDict

LINKTYPE_USB_LINUX = 189
LINKTYPE_USB_LINUX_MMAPPED = 220
# struct mon_bin_hdr (Documentation/usb/usbmon.rst); host byte order (LE here)
HDR = struct.Struct("<QBBBBHbbqiiII8s")          # first 48 bytes, both link types
HDR_MMAPPED_EXTRA = struct.Struct("<iiII")       # interval, start_frame, xfer_flags, ndesc
XFER = {0: "ISO", 1: "INTR", 2: "CTRL", 3: "BULK"}


def read_pcap(path):
    with open(path, "rb") as f:
        gh = f.read(24)
        if len(gh) < 24:
            raise SystemExit(f"{path}: not a pcap file")
        magic = gh[:4]
        if magic in (b"\xd4\xc3\xb2\xa1", b"\x4d\x3c\xb2\xa1"):
            endian = "<"
        elif magic in (b"\xa1\xb2\xc3\xd4", b"\xa1\xb2\x3c\x4d"):
            endian = ">"
        else:
            raise SystemExit(f"{path}: not a classic pcap file (pcapng? capture with dumpcap -P)")
        linktype = struct.unpack(endian + "I", gh[20:24])[0]
        if linktype not in (LINKTYPE_USB_LINUX, LINKTYPE_USB_LINUX_MMAPPED):
            raise SystemExit(f"{path}: link type {linktype} is not Linux usbmon")
        recs = []
        while True:
            rh = f.read(16)
            if len(rh) < 16:
                break
            _, _, incl, _ = struct.unpack(endian + "IIII", rh)
            recs.append((rh, f.read(incl)))
        return gh, linktype, recs


def parse(linktype, data):
    (urb_id, typ, xfer, ep, dev, bus, flag_setup, flag_data, ts_sec, ts_usec,
     status, length, len_cap, setup) = HDR.unpack_from(data, 0)
    hlen = 64 if linktype == LINKTYPE_USB_LINUX_MMAPPED else 48
    ndesc = HDR_MMAPPED_EXTRA.unpack_from(data, 48)[3] if hlen == 64 else 0
    if xfer == 0:
        hlen += 16 * ndesc   # iso descriptors precede the data
    return {
        "id": urb_id, "type": chr(typ), "xfer": xfer, "ep": ep, "dev": dev,
        "bus": bus, "setup": setup if flag_setup == 0 else None,
        "has_data": flag_data == 0, "t": ts_sec + ts_usec / 1e6,
        "status": status, "length": length, "len_cap": len_cap,
        "data": data[hlen:hlen + len_cap] if flag_data == 0 else b"",
    }


def cmd_filter(src, bus, dev, dst):
    gh, linktype, recs = read_pcap(src)
    kept = [(rh, d) for rh, d in recs
            if (lambda p: p["bus"] == bus and p["dev"] == dev)(parse(linktype, d))]
    with open(dst, "wb") as f:
        f.write(gh)
        for rh, d in kept:
            f.write(rh)
            f.write(d)
    print(f"kept {len(kept)} of {len(recs)} records for bus {bus} device {dev} -> {dst}")


def hx(b, limit=None):
    s = b if limit is None else b[:limit]
    out = " ".join(f"{x:02x}" for x in s)
    return out + (f" ... (+{len(b) - limit} bytes)" if limit is not None and len(b) > limit else "")


def bm_desc(bm):
    d = "IN" if bm & 0x80 else "OUT"
    t = ("standard", "class", "vendor", "reserved")[(bm >> 5) & 3]
    r = ("device", "interface", "endpoint", "other")[bm & 3] if (bm & 0x1f) < 4 else f"recip{bm & 0x1f}"
    return f"{d} {t} {r}"


def cmd_report(path, max_packet):
    _, linktype, recs = read_pcap(path)
    pkts = [parse(linktype, d) for _, d in recs]
    if not pkts:
        raise SystemExit("no records")
    t0 = pkts[0]["t"]
    devs = sorted({(p["bus"], p["dev"]) for p in pkts})
    print(f"# FT4222H usbmon report: {path}")
    print(f"records: {len(pkts)}   link type: {linktype}   devices: {devs}")
    print(f"span: {pkts[-1]['t'] - t0:.3f} s\n")

    # Pair submits with completions by URB id, in order.
    pending, events = {}, []
    for p in pkts:
        if p["type"] == "S":
            pending[p["id"]] = p
        elif p["type"] in ("C", "E"):
            s = pending.pop(p["id"], None)
            events.append((s, p))
    for s in pending.values():
        events.append((s, None))
    events.sort(key=lambda sc: (sc[0] or sc[1])["t"])

    print("## Control transfers (in order)\n")
    print(f"{'t(s)':>9}  {'bmReqType':<26} {'bReq':>5} {'wValue':>7} {'wIndex':>7} {'wLen':>5} {'status':>6}  data")
    n_ctrl = 0
    for s, c in events:
        ref = s or c
        if ref["xfer"] != 2:
            continue
        n_ctrl += 1
        if s is None or s["setup"] is None:
            print(f"{ref['t'] - t0:9.4f}  (completion without a captured setup packet) status={ref['status']}")
            continue
        bm, breq, wval, widx, wlen = struct.unpack("<BBHHH", s["setup"])
        data = s["data"] if not bm & 0x80 else (c["data"] if c else b"")
        status = c["status"] if c else "none"
        print(f"{s['t'] - t0:9.4f}  0x{bm:02x} {bm_desc(bm):<21} 0x{breq:02x} 0x{wval:04x}  0x{widx:04x} {wlen:5d} {status!s:>6}  {hx(data, 64)}")
    print(f"\ncontrol transfers: {n_ctrl}\n")

    print("## Timeline (control transfers in full, bulk collapsed into runs)\n")
    run = None

    def flush(r):
        if not r:
            return
        ep = r["ep"]
        d = "IN" if ep & 0x80 else "OUT"
        print(f"{r['t0'] - t0:9.4f}  BULK {d} ep 0x{ep:02x}: {r['n']} transfers over {r['t1'] - r['t0']:.3f} s; "
              f"requested lengths {dict(r['req'])}; actual lengths {dict(r['act'])}; statuses {dict(r['st'])}")
        if r["first"]:
            print(f"{'':11}first data: {hx(r['first'], 48)}")

    for s, c in events:
        ref = s or c
        if ref["xfer"] == 3:
            ep = ref["ep"]
            if run is None or run["ep"] != ep:
                flush(run)
                run = {"ep": ep, "n": 0, "t0": ref["t"], "t1": ref["t"], "req": Counter(),
                       "act": Counter(), "st": Counter(), "first": b""}
            run["n"] += 1
            run["t1"] = (c or s)["t"]
            run["req"][s["length"] if s else "?"] += 1
            run["act"][c["length"] if c else "pending"] += 1
            run["st"][c["status"] if c else "pending"] += 1
            payload = (s["data"] if s and not ep & 0x80 else (c["data"] if c else b""))
            if not run["first"] and payload:
                run["first"] = payload
        elif ref["xfer"] == 2:
            flush(run)
            run = None
            if s and s["setup"]:
                bm, breq, wval, widx, wlen = struct.unpack("<BBHHH", s["setup"])
                print(f"{s['t'] - t0:9.4f}  CTRL 0x{bm:02x} req 0x{breq:02x} wValue 0x{wval:04x} wIndex 0x{widx:04x} wLength {wlen}")
        else:
            flush(run)
            run = None
            print(f"{ref['t'] - t0:9.4f}  {XFER.get(ref['xfer'], ref['xfer'])} ep 0x{ref['ep']:02x} len {ref['length']}")
    flush(run)

    print(f"\n## Bulk IN payload structure (max packet size {max_packet})\n")
    heads, sizes, total = Counter(), Counter(), 0
    for s, c in events:
        if c and c["xfer"] == 3 and c["ep"] & 0x80 and c["data"]:
            d = c["data"]
            sizes[len(d)] += 1
            for off in range(0, len(d), max_packet):
                heads[hx(d[off:off + 2])] += 1
                total += 1
    print(f"completed IN transfers by captured size: {dict(sizes.most_common(10))}")
    print(f"first two bytes of each {max_packet}-byte packet ({total} packets): {dict(heads.most_common(10))}")
    truncated = sum(1 for p in pkts if p["has_data"] and p["len_cap"] < p["length"])
    if truncated:
        print(f"note: {truncated} records were captured truncated (len_cap < length)")


def main(argv):
    if len(argv) >= 6 and argv[1] == "filter":
        cmd_filter(argv[2], int(argv[3]), int(argv[4]), argv[5])
    elif len(argv) >= 3 and argv[1] == "report":
        mp = 512
        if "--max-packet" in argv:
            mp = int(argv[argv.index("--max-packet") + 1])
        cmd_report(argv[2], mp)
    else:
        print(__doc__)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
