#!/usr/bin/env python3
"""Make a freshly linked ocr-core dylib loadable.

The Apple linker emits a symbol string table whose file offset is not pointer
aligned. dyld refuses that addon. This inserts padding in front of the string
table, then ad-hoc signs the file so the code signature stays 16-byte aligned.
The app packager replaces the ad-hoc signature.
"""

import struct
import subprocess
import sys

LC_SEGMENT_64 = 0x19
LC_SYMTAB = 0x02
LC_CODE_SIGNATURE = 0x1D
PAGE = 0x4000


def load_commands(data):
    if data[:4] != b"\xcf\xfa\xed\xfe":
        raise SystemExit("not a little-endian 64-bit Mach-O")
    ncmds = struct.unpack_from("<I", data, 16)[0]
    off = 32
    found = []
    for _ in range(ncmds):
        cmd, cmdsize = struct.unpack_from("<II", data, off)
        found.append((cmd, off, cmdsize))
        off += cmdsize
    return found


def linkedit(data):
    for cmd, off, _cmdsize in load_commands(data):
        if cmd != LC_SEGMENT_64:
            continue
        name = data[off + 8 : off + 24].split(b"\0", 1)[0]
        if name == b"__LINKEDIT":
            return off
    raise SystemExit("missing __LINKEDIT")


def symtab(data):
    for cmd, off, _cmdsize in load_commands(data):
        if cmd == LC_SYMTAB:
            stroff = struct.unpack_from("<I", data, off + 16)[0]
            return off, stroff
    raise SystemExit("missing symbol table")


def align(path):
    raw = bytearray(open(path, "rb").read())
    _off, stroff = symtab(raw)
    if stroff % 8 == 0:
        print(f"already aligned {path}")
        return
    subprocess.check_call(["codesign", "--remove-signature", path])
    data = bytearray(open(path, "rb").read())
    sym_off, stroff = symtab(data)
    pad = (8 - (stroff % 8)) % 8
    # Padding sits in front of the string bytes. Symbol names are offsets from
    # the table start, so moving that start with the bytes keeps every name.
    data[stroff:stroff] = b"\0" * pad
    struct.pack_into("<I", data, sym_off + 16, stroff + pad)
    while len(data) % 16 != 0:
        data.append(0)
    seg = linkedit(data)
    fileoff = struct.unpack_from("<Q", data, seg + 40)[0]
    filesz = len(data) - fileoff
    vmsize = struct.unpack_from("<Q", data, seg + 32)[0]
    if filesz > vmsize:
        pages = (filesz + PAGE - 1) // PAGE
        struct.pack_into("<Q", data, seg + 32, pages * PAGE)
    struct.pack_into("<Q", data, seg + 48, filesz)
    open(path, "wb").write(data)
    subprocess.check_call(["codesign", "-s", "-", "--force", path])
    signed = open(path, "rb").read()
    _off, stroff = symtab(signed)
    if stroff % 8 != 0:
        raise SystemExit(f"string table still misaligned at {stroff:#x}")
    print(f"aligned {path} stroff={stroff:#x}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("usage: align-macho.py <dylib>")
    align(sys.argv[1])
