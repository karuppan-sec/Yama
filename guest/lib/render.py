#!/usr/bin/python3
"""render.py TEMPLATE OUTPUT: replace every @@KEY@@ with the environment variable YAMA_KEY.
Fails if a placeholder has no value, so a half-filled answer file never reaches Windows Setup."""
import os, re, sys
src, dst = sys.argv[1], sys.argv[2]
text = open(src, encoding="utf-8").read()
missing = sorted({k for k in re.findall(r"@@([A-Z0-9_]+)@@", text) if "YAMA_" + k not in os.environ})
if missing:
    sys.exit("render.py: no value for " + ", ".join(missing) + " in " + src)
out = re.sub(r"@@([A-Z0-9_]+)@@", lambda m: os.environ["YAMA_" + m.group(1)], text)
fd = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w", encoding="utf-8", newline="") as f:
    f.write(out)
