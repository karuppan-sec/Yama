#!/bin/bash
# Yama console screen (installs the "yama-screen-watch" service):
#  - each SSH login turns the screen on and prints who connected, from where, and with key or password
#  - pressing any key on Yama's own keyboard also turns it on
#  - after 2 minutes the banner is cleared and an ASCII raven flies across tty1 (no static content, no burn-in)
#  - 3 minutes after the last wake the raven stops and the screen goes off (console blanked + backlight 0)
#  - a new wake restarts the 2 + 1 minutes
# The raven is python3 stdlib at ~5 fps under nice 19; it only redraws its own small area.
# It only follows sshd's journal, so it can never block or slow down a login.
# Install: sudo bash 07-ssh-screen-notify.sh
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Run with sudo"; exit 1; }

cat > /usr/local/sbin/yama-raven <<'EOF'
#!/usr/bin/python3 -I
# yama-raven: an ASCII raven flapping across /dev/tty1 at varying heights until SIGTERM.
import math, os, random, signal, sys, time

FRAMES = [
    [r"  \`-._     _.-'/  ",
     r"   `-. `\ /' .-'   ",
     r"      `-.v.-'(o>   ",
     r"          \\_/\    ",
     r"                   "],
    [r"                   ",
     r"   ._    _   _.    ",
     r"   `-.`-'v'-'.-(o> ",
     r"       `-\\_/\-'   ",
     r"                   "],
    [r"                   ",
     r"                   ",
     r"   .---.v.---.(o>  ",
     r"  /  .-'\\/`-. \   ",
     r"  `-'    `'   `-'  "],
    [r"                   ",
     r"   ._    _   _.    ",
     r"   `-.`-'v'-'.-(o> ",
     r"       `-\\_/\-'   ",
     r"                   "],
]
H, W = len(FRAMES[0]), len(FRAMES[0][0])
tty = open("/dev/tty1", "w")

def out(s): tty.write(s); tty.flush()

def stop(*_):
    out("\033[0m\033[2J\033[H\033[?25h"); sys.exit(0)

signal.signal(signal.SIGTERM, stop); signal.signal(signal.SIGINT, stop)
os.nice(19)
out("\033[0m\033[2J\033[?25l")
try:
    cols, rows = os.get_terminal_size(tty.fileno())
except OSError:
    cols, rows = 240, 67
prev = None
while True:
    base = random.randint(2, max(2, rows - H - 4))
    amp = random.randint(2, max(2, min(8, rows // 6)))
    phase = random.random() * 6.28
    for i, x in enumerate(range(-W, cols, 2)):
        y = int(base + amp * math.sin(phase + x / 18.0))
        y = max(0, min(rows - H, y))
        f = FRAMES[(i // 1) % len(FRAMES)]
        buf = []
        if prev:  # erase previous sprite
            px, py = prev
            for r in range(H):
                c0 = max(px, 0); c1 = min(px + W, cols)
                if c1 > c0: buf.append(f"\033[{py + r + 1};{c0 + 1}H" + " " * (c1 - c0))
        for r, line in enumerate(f):
            c0 = max(x, 0); c1 = min(x + W, cols)
            if c1 > c0: buf.append(f"\033[{y + r + 1};{c0 + 1}H\033[37m" + line[c0 - x:c1 - x] + "\033[0m")
        out("".join(buf)); prev = (x, y)
        time.sleep(0.2)
    time.sleep(random.uniform(1, 4))  # empty sky for a moment between passes
EOF
chmod 755 /usr/local/sbin/yama-raven

cat > /usr/local/sbin/yama-screen-watch <<'EOF'
#!/bin/bash
# yama-screen-watch: wake the console on SSH login or key press; banner 2 min, flying raven 1 min, then off.
BANNER=120   # seconds the banner stays up
TOTAL=180    # seconds from wake to backlight off
BL=$(ls -d /sys/class/backlight/* 2>/dev/null | head -1)
KBD=$(ls /dev/input/by-path/*-event-kbd 2>/dev/null | head -1)
STATE=/run/yama-screen-wake-at   # epoch of the last wake, 0 = screen off
RAVEN=/run/yama-raven.pid

raven_stop() {
  if [ -s "$RAVEN" ]; then kill "$(cat "$RAVEN")" 2>/dev/null; rm -f "$RAVEN"; sleep 0.3; fi
}
raven_start() {
  nice -n 19 /usr/local/sbin/yama-raven & echo $! > "$RAVEN"
}
screen_on() {
  raven_stop
  if [ -n "$BL" ]; then echo 0 > "$BL/bl_power"; cat "$BL/max_brightness" > "$BL/brightness"; fi
  setterm --term linux --blank poke >/dev/tty1 </dev/tty1 2>/dev/null
  date +%s > "$STATE"
}
screen_off() {
  raven_stop
  printf '\033[2J\033[H' >/dev/tty1 2>/dev/null
  setterm --term linux --blank force >/dev/tty1 </dev/tty1 2>/dev/null
  if [ -n "$BL" ]; then echo 0 > "$BL/brightness"; fi
  echo 0 > "$STATE"
}
cleanup() { trap - EXIT TERM INT; raven_stop; screen_on; kill -- -$$ 2>/dev/null; exit 0; }
trap cleanup EXIT TERM INT

setterm --term linux --blank 0 >/dev/tty1 </dev/tty1 2>/dev/null   # we handle blanking ourselves
screen_on

# Timer: banner -> raven -> off.
( while sleep 1; do
    w=$(cat "$STATE" 2>/dev/null || echo 0); [ "$w" = 0 ] && continue
    age=$(( $(date +%s) - w ))
    if [ "$age" -ge "$TOTAL" ]; then screen_off
    elif [ "$age" -ge "$BANNER" ] && ! { [ -s "$RAVEN" ] && kill -0 "$(cat "$RAVEN")" 2>/dev/null; }; then raven_start
    fi
  done ) &

# Keyboard: any key event on Yama's own keyboard wakes the screen.
if [ -n "$KBD" ]; then
  ( while dd if="$KBD" bs=24 count=1 status=none >/dev/null 2>&1; do
      screen_on; sleep 1
    done ) &
fi

# SSH logins.
journalctl -u ssh.service -f -n 0 -o cat | while read -r line; do
  if [[ "$line" =~ ^Accepted\ ([a-z-]+)\ for\ ([^ ]+)\ from\ ([^ ]+)\ port\ ([0-9]+)(.*)$ ]]; then
    method=${BASH_REMATCH[1]}; user=${BASH_REMATCH[2]}; ip=${BASH_REMATCH[3]}; rest=${BASH_REMATCH[5]}
    case "$method" in
      publickey) how="SSH KEY ${rest#*: }" ;;
      password|keyboard-interactive) how="PASSWORD" ;;
      *) how="$method" ;;
    esac
    screen_on
    {
      printf '\r\n\033[1;33m===== SSH incoming connection =====\033[0m\r\n'
      printf ' time : %s\r\n user : %s\r\n from : %s\r\n using: %s\r\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$user" "$ip" "$how"
      printf '\033[1;33m===================================\033[0m\r\n'
    } >/dev/tty1 2>/dev/null
  fi
done
EOF
chmod 755 /usr/local/sbin/yama-screen-watch

cat > /etc/systemd/system/yama-screen-watch.service <<'EOF'
[Unit]
Description=Yama: console on for SSH login or key press (banner 2 min, flying raven 1 min), then off
After=systemd-journald.service getty@tty1.service ssh.service

[Service]
ExecStart=/usr/local/sbin/yama-screen-watch
KillMode=control-group
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable yama-screen-watch.service >/dev/null
systemctl restart yama-screen-watch.service
sleep 2
systemctl is-active yama-screen-watch.service
echo SCREEN-WATCH-INSTALLED
