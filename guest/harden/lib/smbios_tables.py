#!/usr/bin/env python3
"""Write extra SMBIOS structures for a Yama guest, for QEMU's `-smbios file=...`.

QEMU only builds the tables a VM strictly needs (BIOS, system, board, chassis, CPU, memory array/device,
mapped address). Real desktops also list caches (type 7), ports (8), slots (9), the memory-device map (20),
voltage/temperature/current probes (26/28/29) and fans (27). Windows exposes these through WMI
(Win32_CacheMemory, Win32_PortConnector, Win32_SystemSlot, Win32_MemoryDevice, Win32_VoltageProbe,
Win32_TemperatureProbe, Win32_CurrentProbe, Win32_Fan, and the CIM_* classes), and malware checks that
those classes are not empty. Values mimic an AM4 desktop with a Ryzen 5 3600 on a B450M board.

usage: smbios_tables.py OUT.bin MEMORY_MIB
"""
import struct
import sys

UNKNOWN = 0x8000


def structure(stype, handle, body, strings=()):
    head = struct.pack("<BBH", stype, 4 + len(body), handle)
    tail = b"".join(s.encode("ascii") + b"\0" for s in strings) + b"\0"
    if not strings:
        tail = b"\0\0"
    return head + body + tail


def cache(handle, name, level, size_kib, ecc, assoc):
    config = 0x0180 | (level - 1)  # enabled, internal, write-back
    size16 = size_kib if size_kib < 0x8000 else (0x8000 | (size_kib // 64))
    body = struct.pack("<BHHHHHBBBBII", 1, config, size16, size16, 0x0020, 0x0020, 0, ecc, 0x05, assoc,
                       size_kib, size_kib)  # SRAM synchronous, unified
    return structure(7, handle, body, [name])


def port(handle, internal, int_type, external, ext_type, port_type):
    strings = [s for s in (internal, external) if s]  # an empty string must be index 0, not an empty entry
    body = struct.pack("<BBBBB", 1 if internal else 0, int_type,
                       (strings.index(external) + 1) if external else 0, ext_type, port_type)
    return structure(8, handle, body, strings)


def slot(handle, name, slot_type, width, in_use, slot_id, bus, devfn):
    seg = 0 if in_use else 0xFFFF  # empty slots carry "not applicable" bus addresses
    if not in_use:
        bus = devfn = 0xFF
    body = struct.pack("<BBBBBHBBHBB", 1, slot_type, width, 0x04 if in_use else 0x03, 0x04, slot_id,
                       0x0C, 0x01, seg, bus, devfn)  # long slot, 3.3V, PME
    return structure(9, handle, body, [name])


def probe(stype, handle, desc, location, maxv, minv, nominal):
    loc = (0x03 << 5) | location  # status OK
    body = struct.pack("<BBHHHHHIH", 1, loc, maxv, minv, UNKNOWN, UNKNOWN, UNKNOWN, 0, nominal)
    return structure(stype, handle, body, [desc])


def fan(handle, temp_handle, desc, rpm):
    body = struct.pack("<HBBIHB", temp_handle, (0x03 << 5) | 0x03, 1, 0, rpm, 1)  # OK, fan, group 1
    return structure(27, handle, body, [desc])


def onboard(handle, name, dev_type, instance, bus, devfn):
    body = struct.pack("<BBBHBB", 1, 0x80 | dev_type, instance, 0, bus, devfn)  # enabled
    return structure(41, handle, body, [name])


def mapped(handle, start_kib, end_kib, device_handle, array_map_handle):
    body = struct.pack("<IIHHBBB", start_kib, end_kib, device_handle, array_map_handle, 1, 1, 1)
    return structure(20, handle, body)


def main():
    out, mem_mib = sys.argv[1], int(sys.argv[2])
    t = []
    # Ryzen 5 3600: L1 6x64 KiB, L2 6x512 KiB, L3 32 MiB
    t.append(cache(0x7000, "L1 - Cache", 1, 384, 0x04, 0x07))
    t.append(cache(0x7001, "L2 - Cache", 2, 3072, 0x06, 0x07))
    t.append(cache(0x7002, "L3 - Cache", 3, 32768, 0x06, 0x08))
    ports = [
        ("PS2Mouse", 0x0F, "PS2Mouse", 0x0F, 0x0E), ("Keyboard", 0x0F, "Keyboard", 0x0F, 0x0D),
        ("USB1_2", 0x00, "USB 3.1 Gen1", 0x12, 0x10), ("USB3_4", 0x00, "USB 3.1 Gen1", 0x12, 0x10),
        ("USB5_6", 0x00, "USB 2.0", 0x12, 0x10), ("LAN", 0x00, "LAN", 0x0B, 0x1F),
        ("AUDIO", 0x00, "Line in/out/Mic", 0x1F, 0x1D), ("HDMI", 0x00, "HDMI", 0xFF, 0x1C),
        ("DVI", 0x00, "DVI-D", 0xFF, 0x1C), ("SATA6G_1", 0x22, "", 0x00, 0x20),
        ("SATA6G_2", 0x22, "", 0x00, 0x20), ("SATA6G_3", 0x22, "", 0x00, 0x20), ("SATA6G_4", 0x22, "", 0x00, 0x20),
        ("M.2(SOCKET3)", 0xFF, "", 0x00, 0x20), ("USB7_8", 0x00, "USB 2.0", 0x12, 0x10),
        ("U32G1_56", 0x00, "USB 3.1 Gen1", 0x12, 0x10), ("USB1112", 0xFF, "", 0x00, 0x10),
        ("U32G1_34", 0xFF, "", 0x00, 0x10), ("AAFP", 0x1F, "", 0x00, 0x1D), ("COM", 0x1C, "", 0x00, 0x09),
        ("CPU_FAN", 0xFF, "", 0x00, 0xFF), ("CHA_FAN1", 0xFF, "", 0x00, 0xFF), ("CHA_FAN2", 0xFF, "", 0x00, 0xFF),
        ("SPDIF_OUT", 0xFF, "", 0x00, 0x1D), ("TPM", 0xFF, "", 0x00, 0xFF),
    ]
    for i, p in enumerate(ports):
        t.append(port(0x7100 + i, *p))
    t.append(slot(0x7200, "PCIEX16_1", 0xB6, 0x0D, True, 1, 0x01, 0x00))   # 0xB6 = PCIe Gen3 x16, 0xB2 = Gen3 x1
    t.append(slot(0x7201, "PCIEX1_1", 0xB2, 0x08, False, 2, 0x00, 0x00))  # x1
    t.append(slot(0x7202, "PCIEX16_2", 0xB6, 0x0D, False, 3, 0x00, 0x00))
    # q35: RAM below 4 GiB is capped at 2 GiB when the guest has 2.75 GiB or more; the rest sits above 4 GiB.
    # QEMU's own memory device is handle 0x1100 and its mapped-address arrays are 0x1300, 0x1301.
    low = 2048 if mem_mib >= 2816 else mem_mib
    t.append(mapped(0x7300, 0, low * 1024 - 1, 0x1100, 0x1300))
    if mem_mib > low:
        start = 4 * 1024 * 1024
        t.append(mapped(0x7301, start, start + (mem_mib - low) * 1024 - 1, 0x1100, 0x1301))
    t.append(onboard(0x7800, "Onboard - Video", 0x03, 1, 0x00, 0x08))
    t.append(onboard(0x7801, "Onboard - Ethernet", 0x05, 1, 0x03, 0x00))
    t.append(onboard(0x7802, "Onboard - Sound", 0x07, 1, 0x00, 0x1B))
    t.append(probe(26, 0x7403, "+3.3V", 0x07, 3630, 2970, 3300))
    t.append(probe(26, 0x7404, "VDDCR SOC", 0x03, 1350, 700, 1000))
    t.append(probe(28, 0x7502, "VRM Temperature", 0x07, 1250, 50, 480))
    t.append(probe(28, 0x7503, "Chipset Temperature", 0x07, 1000, 50, 450))
    t.append(probe(26, 0x7400, "CPU Core Voltage", 0x03, 1550, 200, 1100))      # mV
    t.append(probe(26, 0x7401, "+12V", 0x07, 13200, 10800, 12000))
    t.append(probe(26, 0x7402, "+5V", 0x07, 5500, 4500, 5000))
    t.append(probe(28, 0x7500, "CPU Temperature", 0x03, 950, 50, 420))        # 1/10 deg C
    t.append(probe(28, 0x7501, "MB Temperature", 0x07, 800, 50, 340))
    t.append(probe(29, 0x7600, "CPU Current", 0x03, 30000, 0, 15000))         # mA
    t.append(fan(0x7700, 0x7500, "CPU Fan", 1180))
    t.append(fan(0x7701, 0x7501, "Chassis Fan 1", 860))
    t.append(fan(0x7702, 0x7501, "Chassis Fan 2", 790))
    with open(out, "wb") as f:
        f.write(b"".join(t))


if __name__ == "__main__":
    main()
