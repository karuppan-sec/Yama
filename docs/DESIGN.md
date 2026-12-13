# Yama installer design

## Goal
The user supplies a Windows ISO; everything else is automatic: host hardening, patched QEMU, CAPEv2,
an unattended Windows guest with anti-VM hardening and lived-in user data, the clean snapshot, and
registration with CAPE.

## Stages

**Stage 0, optional: hands-off Ubuntu.** `autoinstall/` will build an Ubuntu 24.04 autoinstall USB
(user-data with the SSH key and a late-command that clones this repo and runs stage 1 on first boot).
Until then: install Ubuntu Server 24.04 by hand (LVM on the system disk, default VG `ubuntu-vg`).

**Stage 1: host (`install.sh` → `ansible/site.yml`, local connection).** Ansible because every step
must be safe to re-run after a failure or on an already-built host. The two long CAPE scripts
(`kvm-qemu.sh`, `cape2.sh`) are not idempotent, so each runs once behind a marker in
`/var/lib/yama-install/`; delete the marker to force a rebuild. `kvm-qemu.sh` needs a reboot: the
play writes `needs-reboot` and stops, and `--auto-reboot` installs a one-shot unit that re-runs
the installer after boot.

**Stage 2: guest (`guest/build-guest.sh`).** Ported from the first hand-built guest (win10-01, 2026-12-10).
Steps: `prep` (apps) → `iso` (prep CD) → `define` → `install` → `wait` (agent + DONE marker) → `finalize`
(pull logs, delete build files, eject CDs) → `snapshot` (live `clean`) → `register` (kvm.conf, cape.service)
→ `test` (a 7-Zip installer must come back with monitored processes).
Templates in `guest/templates/` are the proven files with `@@NAME@@` placeholders; `lib/render.py` refuses
to write a file with a placeholder left unfilled. Per-guest identity (MAC, serials, computer name, password)
is generated once and kept in `/var/lib/yama-install/guests/<name>/`, so a rebuild looks like the same PC.

Lessons from the first build that the scripts depend on:
- `cape.service` powers off every VM listed in kvm.conf when it starts, and crash-loops on CAPE's sample
  entries. Stage 1 empties `machines`; stage 2 stops CAPE while building and enables it after the snapshot.
- Disks are `type='file'`, not pool volumes: virt-aa-helper doesn't add pool volumes to the AppArmor profile.
- ufw must let `virbr0` reach the result server, or reports come back empty.
- The agent's scheduled task needs no time limit and restart-on-failure, or it doesn't come back after an unclean stop.
- Defender is disabled from a Safe Mode pass (RunOnce, since Task Scheduler doesn't run in Safe Mode).
- `wuauserv` only stays off with the registry `Start=4`.
- Firefox needs `policies.json`, or it opens its welcome page on every logon.
- Windows keeps the RTC in local time: the domain's clock is offset by the guest's UTC offset.
- Eject the CDs with separate `--live` and `--config` calls, then check: combined, it failed silently and
  the prep CD (with the guest password) ended up inside the snapshot.
- `quiet.ps1` (run at finalize) stops OneDrive/Edge/Copilot/Store updaters and servicing churn, and keeps a
  stop screen up (AutoReboot=0) so a bugcheck shows in CAPE's screenshots.
- CAPE is patched (`ansible/roles/cape/files/yama-cape.patch`, pinned to CAPE cd68b9f): `sysinject=0` by
  default in interactive runs keeps the monitor out of critical processes (it caused CRITICAL_PROCESS_DIED),
  and the guest clock is set as UTC so the guest's own time zone applies.
- The answer file's UI language must match the ISO (English International is en-GB, not en-US).

## Network rule
Analysis guests never reach the internet directly. Each analysis runs with no network (CAPE route
`none`, the host default) or through Tor (route `tor`); a VPN route comes later. Enforced on the host,
not just in the UI: libvirt's `default` network is redefined isolated (no `<forward>`, DNS off), ufw
denies routed traffic, `routing.conf` keeps `internet = none`, and Tor listens only on the bridge
(TransPort 9040, DNSPort 5353) with cape-rooter redirecting guest traffic to it.
The guest build needs no internet: every installer is on the prep CD.

## Later, optional features
- Tailscale for phone access, and a CAPE web login (from the "Control Yama securely from mobile" work).
- A second guest (Windows 11 LTSC).

## Open items
- Neither stage has been run end to end on a fresh machine yet.
- The app download links (7-Zip, Python, VC++, Firefox, Acrobat) haven't been fetched by the script yet.
- Windows 11 is refused for now (TPM/Secure Boot). The Intel anti-VM profile and CPU model are untested.
