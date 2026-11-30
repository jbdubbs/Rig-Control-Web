# RigControl Web (Headless)

Open-source web app for controlling amateur radio equipment via [Hamlib](https://github.com/Hamlib/Hamlib). This image runs the **headless backend only** (no Electron/GUI, no video-source feature) — a good fit for a dedicated radio-controller box (x64 mini PC, N100/N150, an old laptop, a NAS) running in the shack, controlled remotely from any browser.

Full-featured desktop builds (Windows/macOS/Linux, with the video feed) are on the [GitHub Releases page](https://github.com/jbdubbs/Rig-Control-Web/releases).

**Latest release: v1.6.0** — adds configurable Controls and RF Levels panels, SWR protection, CM108 GPIO PTT, an "Already Hunted" mark on spots, a per-device UI scale, and admin tools (update check, single-session limit, header text). See the [full release notes](https://github.com/jbdubbs/Rig-Control-Web/releases/tag/v1.6.0) for details.

## Quick start (Docker Compose)

```bash
curl -O https://raw.githubusercontent.com/jbdubbs/Rig-Control-Web/main/docker-compose.yml
export DIALOUT_GID=$(getent group dialout | cut -d: -f3)
export AUDIO_GID=$(getent group audio | cut -d: -f3)
# edit the serial device line in docker-compose.yml to match your radio, then:
docker compose up -d
```

Browse to `https://<controller-ip>:3000` and log in as `ADMIN` / `admin` (forced password change on first login).

Tags: `latest` and version-pinned (e.g. `1.6.0`). Multi-arch: `linux/amd64` and `linux/arm64` (Raspberry Pi 3/4/5 on a 64-bit OS). Docker pulls the right one for your machine automatically.

## Full documentation

- [Headless Deployment guide](https://github.com/jbdubbs/Rig-Control-Web/wiki/Headless-Deployment) — device access (serial/audio/FT4222), `docker run`, systemd, rootless-container caveats, firewall
- [Wiki](https://github.com/jbdubbs/Rig-Control-Web/wiki) — full user guide
- [Source / issues](https://github.com/jbdubbs/Rig-Control-Web)
