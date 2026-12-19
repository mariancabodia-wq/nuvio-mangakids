# Manga-Kids (RO) — Nuvio Provider

Standalone Nuvio plugin for Romanian-subtitled anime from `manga-kids.com`.

- Requires a **Romanian VPN/IP**; if geo-blocked (`Not available for this area`), it logs a warning and returns `[]` immediately instead of timing out.
- Maps TMDB IDs via `arm.haglund.dev` + AniList GraphQL to Manga-Kids WordPress REST categories (`/wp-json/wp/v2/`).
- Resolves `sendvid` (direct MP4) and `vidhide` (pure-JS Packer unpacker emitting `hls4`/`hls3`/`hls2`).
