#!/usr/bin/env python3
"""Tiny CAPE database helper for yama-harden-guest (run as user cape inside CAPE's env).

  capedb.py info NAME            -> JSON {name,label,ip,snapshot,locked,busy}
  capedb.py lock NAME            -> exit 0 once Yama holds CAPE's lock on NAME, 3 if CAPE holds it
  capedb.py unlock NAME
  capedb.py set-snapshot NAME SNAP
A locked machine is never handed a new analysis by CAPE's scheduler; this is the same lock CAPE uses.
"""
import json
import os
import sys

CAPE_ROOT = os.environ.get("CAPE_ROOT", "/opt/CAPEv2")
sys.path.insert(0, CAPE_ROOT)
os.chdir(CAPE_ROOT)
from sqlalchemy import text  # noqa: E402

from lib.cuckoo.core.database import Database  # noqa: E402

try:
    from lib.cuckoo.core.database import init_database

    init_database(exists_ok=True)
except Exception:
    pass

db = Database()


def q(sql, **kw):
    with db.engine.begin() as c:
        r = c.execute(text(sql), kw)
        return r.mappings().all() if r.returns_rows else r.rowcount


def main():
    cmd, name = sys.argv[1], sys.argv[2]
    rows = q("SELECT name, label, ip, snapshot, locked FROM machines WHERE name = :n", n=name)
    if not rows:
        print(f"no CAPE machine named {name}", file=sys.stderr)
        sys.exit(2)
    m = dict(rows[0])
    if cmd == "info":
        m["busy"] = q("SELECT count(*) AS n FROM tasks t JOIN guests g ON g.task_id = t.id "
                      "WHERE g.name = :n AND t.status IN ('running')", n=name)[0]["n"]
        print(json.dumps(m))
    elif cmd == "lock":
        got = q("UPDATE machines SET locked = true, locked_changed_on = now() AT TIME ZONE 'UTC' "
                "WHERE name = :n AND locked = false", n=name)
        sys.exit(0 if got == 1 else 3)
    elif cmd == "unlock":
        q("UPDATE machines SET locked = false, locked_changed_on = now() AT TIME ZONE 'UTC' WHERE name = :n", n=name)
    elif cmd == "set-snapshot":
        q("UPDATE machines SET snapshot = :s WHERE name = :n", s=sys.argv[3], n=name)
    else:
        sys.exit(f"unknown command {cmd}")


if __name__ == "__main__":
    main()
