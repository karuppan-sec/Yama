# yama-ctl: End and revert for Yama

Loopback-only service (127.0.0.1:8091) that ends a CAPE run on request and reverts the guest.
nginx (owned by the UI deploy, /etc/nginx/sites-available/yama-ui) proxies `/yama-api/` to it with cookies, no token.

- Auth: CAPE's Django session (`sessionid`). Owner of the task, or staff/superuser, only.
- Writes: `X-CSRFToken` must equal the `csrftoken` cookie; Origin (if sent) must match Host.
- Stop: CAPE's `stop_analysis_task(mode="stop")`. CAPE destroys the VM and processes the report.
- Revert: when CAPE unlocks the machine, yama-ctl takes CAPE's machine lock, `snapshot-revert <snap> --paused`, `destroy`, unlock. Snapshot name read from CAPE's DB each time.

## API
- `GET /yama-api/health` -> `{"ok":true}`
- `GET /yama-api/whoami` -> `{"user","id","admin"}` / 401
- `POST /yama-api/tasks/<id>/end` -> 202 `{"ok":true,"task_id","state":"stopping","message","by","machine","at"}`
- `GET /yama-api/tasks/<id>/end` -> 200 `{"task_id","task_status", "state"?, "message"?, ...}`; state goes stopping -> stopped -> reverted (or error)
- Errors: `{"error":true,"error_value":"..."}` with 401/403/404/409/500

## Install
    sudo install -d -m 755 /usr/local/lib/yama-ctl
    sudo install -m 644 yamactl.py /usr/local/lib/yama-ctl/
    sudo install -m 644 yama-ctl.service /etc/systemd/system/
    sudo systemctl daemon-reload && sudo systemctl enable --now yama-ctl

Undo: `sudo systemctl disable --now yama-ctl`, remove the unit and /usr/local/lib/yama-ctl.
Note: PrivateTmp must stay off (CAPE's settings.py needs the rooter socket in /tmp).
