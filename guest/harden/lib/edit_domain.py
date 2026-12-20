#!/usr/bin/env python3
"""Add Yama's hardware disguise to a libvirt domain XML (idempotent).

usage: edit_domain.py IN.xml OUT.xml HWDIR [--no-oem]
Adds, inside <qemu:commandline>:
  -machine x-oem-id=ALASKA,x-oem-table-id=A M I     ACPI table OEM fields instead of BOCHS/BXPC
  -smbios file=HWDIR/smbios.bin                     cache/port/slot/probe/fan/memory-map tables
  -acpitable file=HWDIR/ssdt-yama.aml               a thermal zone
Any earlier copies of those three are replaced; everything else (e.g. -cpu) is kept as is.
"""
import sys
import xml.etree.ElementTree as ET

QNS = "http://libvirt.org/schemas/domain/qemu/1.0"
ET.register_namespace("qemu", QNS)
OURS = ("-machine", "-smbios", "-acpitable")


def main():
    src, dst, hw = sys.argv[1:4]
    oem = "--no-oem" not in sys.argv[4:]
    tree = ET.parse(src)
    dom = tree.getroot()
    cl = dom.find(f"{{{QNS}}}commandline")
    if cl is None:
        cl = ET.SubElement(dom, f"{{{QNS}}}commandline")
    args = [a.get("value") for a in cl.findall(f"{{{QNS}}}arg")]
    kept, i = [], 0
    while i < len(args):
        if args[i] in OURS and i + 1 < len(args) and (
            args[i] != "-machine" or "x-oem-id" in args[i + 1]
        ) and (args[i] != "-smbios" or args[i + 1].startswith("file=")):
            i += 2
            continue
        kept.append(args[i])
        i += 1
    new = list(kept)
    if oem:
        new += ["-machine", "x-oem-id=ALASKA,x-oem-table-id=A M I"]
    new += ["-smbios", f"file={hw}/smbios.bin", "-acpitable", f"file={hw}/ssdt-yama.aml"]
    for a in cl.findall(f"{{{QNS}}}arg"):
        cl.remove(a)
    for v in new:
        ET.SubElement(cl, f"{{{QNS}}}arg", value=v)
    ET.indent(tree)
    tree.write(dst, encoding="unicode")


if __name__ == "__main__":
    main()
