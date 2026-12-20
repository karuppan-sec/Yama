# Yama for Windows

One app that installs Yama on a Linux server from your Windows PC, then sits in the tray and shows how
the server is doing.

## What you need

- A machine for the sandboxes with Ubuntu Server 24.04 installed (default disk layout, with LVM), an
  x86_64 CPU with virtualization turned on, 16 GB RAM for two sandboxes (8 GB for one), on your network.
- The account you made while installing Ubuntu, and its password.
- A Windows 10 22H2 x64 ISO from Microsoft.

## What it does

1. **Server**: logs in once with the password, shows the server's identity (host key fingerprint) and
   pins it, and checks the OS, CPU, RAM and disk space.
2. **Setup**: ISO, one or two sandboxes, where analyses are stored (an existing `yama-data` disk is kept),
   Tailscale for phone/laptop access, and optional details (sandbox persona, time zone, extra SSH keys).
3. **Security**: SSH is always locked to keys (the app makes its own key and proves it works before
   password login is turned off) and sandboxes are always contained. Closing every other inbound port on
   the server is **your choice** on this page.
4. **Install**: copies the installer to `/opt/yama`, runs it as a systemd job (so it keeps going if the PC
   sleeps), follows the log through the reboot, copies the ISO with resume and a checksum, builds the
   first sandbox, clones the second, and shows the admin login once.

Closing the window hides Yama to the tray. The tray icon's tooltip says whether everything is healthy;
opening it shows CPU, memory, disks, sandboxes, analysis counts and each component's state.

Nothing is stored on the PC except `%APPDATA%\Yama\server.json` (address, user, host key) and the app's
own SSH key. The password is never saved.

## Build

GitHub Actions builds it on every change (`.github/workflows/windows-app.yml`); the exe is in the run's
artifacts. Locally on Windows (Node 22, Rust, WebView2):

    cd client && npm ci && npm run build
    cd ../windows/yama-setup && npm ci && npx tauri build

The Linux side (installer, guest builder, server helpers, web client) is packed into the exe at build time,
so an app build always carries the matching installer.
