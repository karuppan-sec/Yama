# Yama UI server side

| File | Installed as |
|---|---|
| yama_ui_api.py | /usr/local/lib/yama-ui/ (ownership checks, run lists, users and quotas) |
| yama-ui-api.service, yama-ctl.service | /etc/systemd/system/ |
| yamactl.py | /usr/local/lib/yama-ctl/ (End and revert) |
| yama_guests.py | /usr/local/lib/yama-ctl/ (Guests page: admins start guest hardening; see guest/harden/) |
| yama-ui.conf | /etc/nginx/sites-available/yama-ui (127.0.0.1:8090, tailnet :8443) |
| yama-cape-admin.conf | /etc/nginx/sites-available/yama-cape-admin (127.0.0.1:8092, tailnet :443, admins only) |

The Ansible role `yama_ui` installs all of these (and `guacamole` the live desktop); it swaps the tailnet
name in the nginx sites for the host's own. `yama-status.sh` is the read-only health probe the Windows app
sends over SSH (nothing to install).
