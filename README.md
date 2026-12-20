# Yama (beta)

> **⚠️ BETA (v0.2.0-beta).** Installed end to end on one fresh lab host so far (Ubuntu Server 24.04.5,
> AMD laptop, one Windows 10 guest) with the Windows app. Expect rough edges. **This is a malware sandbox:
> run it only on a dedicated, isolated machine you are prepared to wipe**, never on a computer holding
> anything you care about.

One installer for a CAPEv2 malware sandbox: a fresh Ubuntu Server 24.04 machine in, a working
sandbox with a hardened Windows analysis VM out. The only thing you bring is a Windows ISO.

## Install from Windows (recommended)

`windows/yama-setup` is a Windows app that installs everything on the Linux server over SSH: you give it
the server's address, the Ubuntu account and its password, and a Windows 10 ISO. It hardens SSH, asks
before closing other ports, builds one or two sandboxes, sets up the web UI on your LAN (Tailscale
optional) and then sits in the tray showing the server's health. See [windows/README.md](windows/README.md).
The exe is built by GitHub Actions (`.github/workflows/windows-app.yml`) and attached to each release.

## Install by hand on the server

```bash
# on the new host, as the Ubuntu install user
git clone <this repo> yama && cd yama
cp config/yama.example.yml config/yama.yml && nano config/yama.yml   # SSH key, LAN, Wi-Fi, disks
sudo ./install.sh --auto-reboot          # stage 1: host (reboots once, continues by itself)
sudo ./guest/build-guest.sh --iso ~/Win10_22H2_x64.iso   # stage 2: Windows guest (~40 min, unattended)
```

Re-running either stage is safe: steps that are already done are skipped.
The log is `/var/log/yama-install.log`; the long builds also log to `/srv/yama-data/logs/`.

## What stage 1 does

| Step | Role | Notes |
|---|---|---|
| Packages, sudo, security-only updates | `base` | Unattended security upgrades, but never QEMU, libvirt or SeaBIOS (an Ubuntu build would undo CAPE's anti-VM patches); no automatic reboot. |
| Lid/idle never sleeps | `nosleep` | For laptop hosts. |
| Wi-Fi (optional) + RTL8821CE fix | `wifi` | Password lives only in `/etc/netplan` (mode 600). |
| Key-only SSH, no root, one user | `ssh_hardening` | Refuses to run without a real key, so you can't lock yourself out. |
| Firewall | `firewall` | SSH from your LAN only; VMs may reach the result server, DHCP, DNS. |
| Data disk + VM image volume | `storage` | Only formats a disk when you name it **and** set `wipe: true`. |
| Console screen off, wakes on SSH login | `screen_watch` | Optional. |
| Anti-VM patched QEMU/SeaBIOS/libvirt | `cape_kvm` | CAPE's `kvm-qemu.sh`, with CPU strings matched to the host vendor. Reboot after. |
| Guest network: never direct internet | `guest_network` | Isolated libvirt bridge (no NAT, no DNS), ufw denies routing, CAPE `internet = none`. Per analysis: no network (default) or Tor (local Tor daemon, transparent proxy on virbr0). VPN later. |
| Optional: Tailscale access | `remote_access` | Off by default. SSH and the CAPE UI (with a login) over your tailnet only; guests are blocked from the tailnet. |
| Guest hardening (anti-VM) | `guest_harden` | SMBIOS/ACPI tables and identity per guest; see `guest/harden/`. |
| Web UI, live desktop | `yama_ui`, `guacamole` | nginx, the analyst UI, its API helpers and End-and-revert service (`server/`), Guacamole for the live guest desktop. Served on your LAN (the Windows app sets `lan_ui`) or over Tailscale; otherwise loopback only. |
| CAPEv2 | `cape` | `cape2.sh base`; storage on the data disk; result server on port 62743 (not the 2042 default); UI on port 8000, closed by the firewall (reach it through an SSH tunnel). |

## What stage 2 does

You bring a Windows 10 x64 ISO (any language; Microsoft's official download). `guest/build-guest.sh`:

1. Reads the edition and language from the ISO and checks its hash against known-good builds (warns if unknown).
2. Downloads the guest's apps once (7-Zip, 32-bit Python 3.12 + Pillow, VC++ runtimes, Firefox, optional Acrobat Reader), hash-checked where pinned.
3. Builds a prep CD: an answer file for an unattended install (local user, auto-logon, no Microsoft account), the prep scripts and CAPE's agent.
4. Defines the VM so it doesn't look like one: q35, SATA disk, Intel e1000e NIC, ASUS/AMI SMBIOS, a desktop CPU name, KVM hidden, random serials and MAC.
5. Windows installs and prepares itself (~25 min): static IP, Defender (disabled from Safe Mode, so Tamper Protection can't undo it), Update, UAC, firewall and SmartScreen off, apps, agent at logon, and a lived-in profile with documents, photos, recent files and browser history.
6. Takes the live `clean` snapshot, registers the VM in CAPE's `kvm.conf`, starts the scheduler and runs a test analysis that must report real behaviour.

Each step can be run alone (`--step`) or resumed (`--from`). The guest password is generated on the host and kept root-only.

## Repository layout

| Folder | What it is |
|---|---|
| `install.sh`, `ansible/`, `config/` | Stage 1: host installer |
| `guest/` | Stage 2: Windows guest builder (`build-guest.sh`, `clone-guest.sh`), guest hardening |
| `client/` | Web UI (React + TypeScript, Vite): submit samples, watch the live guest desktop, read reports |
| `server/` | Server side of the UI: nginx sites, UI API, End-and-revert service, health probe |
| `windows/` | Windows setup and tray app (Tauri: Rust + React) |
| `docs/` | Design notes and lessons learned |

## Secrets

Nothing secret is stored in this repo. `config/yama.yml` (Wi-Fi password) is git-ignored, the CAPE
database password and each guest's password are generated on the host and kept root-only
(`/root/cape-db-password`, `/var/lib/yama-install/guests/<name>/`), and SSH keys are public keys only.

See [docs/DESIGN.md](docs/DESIGN.md) for how it fits together and what is left.

## Licence

GPL-3.0 (see [LICENSE](LICENSE)). Yama patches and drives [CAPEv2](https://github.com/kevoreilly/CAPEv2); CAPE itself is
installed from its own repository under its own licence.
