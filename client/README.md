# Yama web client

React + Vite. `npm ci && npm run build` makes `dist/`, which Yama serves from `/srv/yama-ui/current`
(one directory per release under `/srv/yama-ui/releases/`; repoint the symlink to deploy or roll back).

`.env.production` makes a production build talk to CAPE. `npm run dev` without a `.env.local` runs the
demo UI with simulated analyses.
