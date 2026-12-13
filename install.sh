#!/bin/bash
# Yama stage 1: turn a fresh Ubuntu Server 24.04 into a CAPEv2 sandbox host.
#
#   sudo ./install.sh                 # run (or re-run) every step; safe to repeat
#   sudo ./install.sh --auto-reboot   # reboot by itself when needed and carry on afterwards
#   sudo ./install.sh --tags cape     # run only some steps (see ansible/site.yml)
#
# Settings come from config/yama.yml (copy config/yama.example.yml).
# Progress is logged to /var/log/yama-install.log.
set -euo pipefail

HERE="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
CONF="$HERE/config/yama.yml"
STATE=/var/lib/yama-install
LOG=/var/log/yama-install.log
AUTO_REBOOT=0
EXTRA=()
while [ $# -gt 0 ]; do
  case "$1" in
    --auto-reboot) AUTO_REBOOT=1 ;;
    --config) CONF="$2"; shift ;;
    *) EXTRA+=("$1") ;;
  esac
  shift
done

die() { echo "yama-install: $*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || die "run with sudo"
[ -f "$CONF" ] || die "no $CONF; copy config/yama.example.yml to config/yama.yml and edit it"
. /etc/os-release
[ "$ID" = ubuntu ] && [ "$VERSION_ID" = "24.04" ] || die "CAPEv2 needs Ubuntu 24.04 (this is $PRETTY_NAME)"
grep -Eqw 'vmx|svm' /proc/cpuinfo || die "CPU virtualization (VT-x/AMD-V) is off or missing; enable it in the BIOS"
[ "$(uname -m)" = x86_64 ] || die "x86_64 only"

mkdir -p "$STATE"
exec > >(tee -a "$LOG") 2>&1
echo "=== $(date -Is) yama-install start ($HERE) ==="

# Ubuntu's "ansible" package bundles the community.general and ansible.posix collections we use.
if ! dpkg -s ansible >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq ansible python3-apt >/dev/null
fi

rm -f "$STATE/needs-reboot"
cd "$HERE/ansible"
ANSIBLE_CONFIG="$HERE/ansible/ansible.cfg" ansible-playbook site.yml \
  -e "@$CONF" -e "yama_src=$HERE" "${EXTRA[@]}"

if [ -f "$STATE/needs-reboot" ]; then
  reason=$(cat "$STATE/needs-reboot")
  if [ "$AUTO_REBOOT" = 1 ]; then
    # One-shot unit that runs the installer again after the reboot, then removes itself.
    cat > /etc/systemd/system/yama-install-resume.service <<UNIT
[Unit]
Description=Yama installer: continue after reboot
After=network-online.target
Wants=network-online.target
[Service]
Type=oneshot
ExecStart=$HERE/install.sh --auto-reboot --config $CONF
[Install]
WantedBy=multi-user.target
UNIT
    systemctl daemon-reload
    systemctl enable yama-install-resume.service >/dev/null
    echo "=== reboot needed ($reason); rebooting, the install continues by itself (log: $LOG) ==="
    sleep 5; systemctl reboot
  else
    echo "=== reboot needed ($reason). Reboot, then run: sudo $HERE/install.sh ==="
  fi
  exit 0
fi

systemctl disable yama-install-resume.service >/dev/null 2>&1 || true
rm -f /etc/systemd/system/yama-install-resume.service
date -Is > "$STATE/host-done"
echo "=== $(date -Is) YAMA HOST READY. Next: sudo $HERE/guest/build-guest.sh --iso /path/to/Windows.iso ==="
