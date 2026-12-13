# Yama client

React + TypeScript (Vite) front end for Yama, in the "Blueprint" style: near-black technical grid, isometric wireframes, one ember accent.

## Screens

- **Submit** (`#/`): three input types: **File** (upload, or fetch from a download link), **URL** (opened in Edge inside the guest), **Code** (PS1, JS, VBS, BAT, HTA, PY). The isometric scene tells what happens: the sample (ember cube) waits above the guest VM, the lid opens, the sample drops in, the guest seals and pulses while it runs, evidence (PCAP, MEMORY, FILES) rises out, and the guest flashes back to its clean snapshot.
- **Analysis** (`#/analysis/<id>`): live guest desktop (CAPE's Guacamole session in an iframe), countdown, latest behaviour, provisional verdict, and severity blocks: one block per signature, height = severity, in the order seen. The mini scene in the sidebar mirrors the guest's state.

Works on a phone (single column below 1100 px). Respects reduced motion.

## Run

```bash
npm install
cp .env.example .env.local   # VITE_YAMA_API=mock runs with a simulated guest
npm run dev                  # http://localhost:5173
npm run build                # type-check + production build into dist/
```

## Talking to CAPE

Set `VITE_YAMA_API=cape`, `CAPE_URL` and `CAPE_TOKEN` in `.env.local`. The dev server proxies `/apiv2` and `/guac` to CAPE and adds the token server-side, so it never reaches the browser.

Uses CAPE apiv2: `tasks/create/file/`, `tasks/create/url/`, `tasks/create/dlnexec/`, `tasks/view/<id>/`, `tasks/get/report/<id>/json/`. Code submissions are wrapped into a file (`snippet.ps1` etc.) with the matching analysis package.

To verify on Yama before relying on it:
- CAPE package names (`ps1`, `js`, `vbs`, `batch`, `hta`, `python`, `edge`) on this CAPE build.
- The Guacamole live-desktop path (`VITE_GUAC_PATH`, default `/guac/`) and the `interactive=1` option.
- CAPE produces signatures after processing, so in real mode the verdict and blocks fill in when the report lands; demo mode streams them live.

Screenshot, +2 min and End and revert are disabled until the Yama backend (sandboxd) exposes them.
