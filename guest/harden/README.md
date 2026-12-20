# Guest hardening

`yama-harden-guest GUEST` makes a CAPE Windows guest look like real hardware and rebuilds its clean
snapshot. It runs as root and takes about 35 minutes; the other guests keep running analyses.

1. Takes the guest out of rotation with CAPE's own machine lock (waits for a running analysis).
2. Boots the current snapshot and shuts Windows down cleanly.
3. Adds to the domain (via `qemu:commandline`): ACPI OEM IDs `ALASKA` / `A M I` instead of BOCHS/BXPC,
   extra SMBIOS tables (`lib/smbios_tables.py`: caches, ports, slots, onboard devices, memory map,
   voltage/temperature/current probes, fans) and an ACPI thermal zone (`lib/ssdt-yama.asl`).
   Ejects any install CDs.
4. Grows the disk to 120 GB (`YAMA_DISK_GB`), cold boots, extends C:.
5. Idles 20 minutes (`YAMA_WARM_MIN`) so uptime looks real, snapshots as `clean-YYYYMMDD-HHMM`,
   points CAPE (kvm.conf and its database) at it and hands the guest back. The old snapshot is kept.

`yama-harden-guest --rollback GUEST` restores the previous domain definition and snapshot.
Progress: `/var/lib/yama-harden/GUEST/status.json`, log `/var/lib/yama-harden/GUEST/last.log`.

Admins can start both from the UI (Guests page): yama-ctl (`server/yama_guests.py`, user cape) may start
only `yama-harden@GUEST.service` and `yama-harden-rollback@GUEST.service`, allowed by
`polkit/50-yama-harden.rules`. The Ansible role `guest_harden` installs all of this.

Measured on Yama (2026-12-14): al-khaser flags went from 26 to 9 of 336. What is left: four checks
that see CAPE's monitor, no user input, two ACPI checks (WAET table and the fw_cfg device need a
patched QEMU), Hyper-V global objects (also flagged on stock Windows 10) and RDTSC timing (not
fixable under KVM).
