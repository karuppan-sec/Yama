#!/usr/bin/python3
"""config.py CONFIG.yml: print the guest settings as shell assignments (defaults filled in)."""
import shlex, sys, yaml
cfg = yaml.safe_load(open(sys.argv[1])) or {}
g = cfg.get("guest") or {}
cape = cfg.get("cape") or {}
d = {
    "NAME": "win10-01", "IP": "", "MEM_GIB": 4, "VCPUS": 2, "DISK_GB": 60,
    "USERNAME": "daniel", "FULLNAME": "Daniel Ortiz", "COMPUTERNAME": "auto",
    "TIMEZONE": "India Standard Time", "UTC_OFFSET_MIN": 330,
    "SYSTEM_LOCALE": "en-IN", "USER_LOCALE": "en-IN", "INPUT_LOCALE": "0409:00000409",
    "EDITION": "Pro", "ACROBAT": True,
}
keys = {"name": "NAME", "ip": "IP", "memory_gib": "MEM_GIB", "vcpus": "VCPUS", "disk_gb": "DISK_GB",
        "username": "USERNAME", "fullname": "FULLNAME", "computer_name": "COMPUTERNAME",
        "timezone": "TIMEZONE", "utc_offset_minutes": "UTC_OFFSET_MIN", "system_locale": "SYSTEM_LOCALE",
        "user_locale": "USER_LOCALE", "input_locale": "INPUT_LOCALE", "edition": "EDITION", "acrobat": "ACROBAT"}
for k, v in g.items():
    if k in keys:
        d[keys[k]] = v
net = str(cape.get("vm_network", "192.168.122"))
d["NET"] = net
d["IP"] = d["IP"] or net + ".101"
d["ACROBAT"] = "1" if str(d["ACROBAT"]).lower() in ("1", "true", "yes") else "0"
d["USER"] = cfg.get("yama_user", "yama")
d["DATA"] = (cfg.get("data_disk") or {}).get("mount", "/srv/yama-data")
d["POOL_DIR"] = (cfg.get("vm_pool") or {}).get("mount", "/var/lib/libvirt/images/yama")
for k, v in d.items():
    print("G_%s=%s" % (k, shlex.quote(str(v))))
