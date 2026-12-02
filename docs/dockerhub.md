# LESSWATCH

**A self-hosted cinema for your people.** Watch in sync, talk, chat, and browse together from your own server.

[![Docker image](https://github.com/hetcharusat/lesswatch/actions/workflows/docker-publish.yml/badge.svg?branch=main)](https://github.com/hetcharusat/lesswatch/actions/workflows/docker-publish.yml)
[![Docker pulls](https://img.shields.io/docker/pulls/h4het/lesswatch?logo=docker)](https://hub.docker.com/r/h4het/lesswatch)

[Source and full documentation](https://github.com/hetcharusat/lesswatch) · [Issues](https://github.com/hetcharusat/lesswatch/issues) · [Image tags](https://hub.docker.com/r/h4het/lesswatch/tags)

## What is included?

- React frontend and Node.js backend, with synchronized playback and room chat.
- Member accounts, first-run setup, an admin panel, and a media library.
- FFmpeg, aria2, and yt-dlp for supported media workflows.
- Integration with separate LiveKit voice/camera and optional Neko shared-browser containers.

LiveKit, Neko, and Caddy are separate services in the project's Compose file. A pull of this app image does not create those services or configure HTTPS by itself. Browser codec support, source access, and server capacity still determine what can play smoothly.

## Quick install on a Linux VM

The installer configures Docker and the selected services:

```bash
curl -fsSL https://raw.githubusercontent.com/hetcharusat/lesswatch/main/install.sh | bash
```

Review the script before running it. It changes host configuration and may add emergency swap on a low-memory VM. Existing swap is preserved; managed/container environments are skipped.

## Run with Docker Compose

```bash
git clone https://github.com/hetcharusat/lesswatch.git
cd lesswatch
cp .env.example .env
```

Edit `.env`: set unique `LIVEKIT_API_SECRET` and `VAULT_SECRET` values, and uncomment or add `LESSWATCH_IMAGE=h4het/lesswatch:latest`. For example, use `openssl rand -hex 32` to generate each secret separately.

```bash
docker compose pull watch-together livekit
docker compose up -d --no-build watch-together livekit
```

Open `http://localhost:3000` or `http://YOUR_SERVER_IP:3000` and create the first administrator. Use HTTPS for remote microphone and camera access. The [full README](https://github.com/hetcharusat/lesswatch#https-and-networking) covers Caddy, Neko, WebRTC ports, and networking.

## Platforms and tags

| Tag | Purpose |
| --- | --- |
| `latest` | Latest published image from the main branch. |
| `sha-<commit>` | A specific commit, useful for pinning or rollback. |
| Version tags | Published when a `v…` release tag is built. |

Images support **linux/amd64** and **linux/arm64**. Publishing runs source tests and an AMD64 container smoke test before pushing the multi-platform image.

```bash
docker pull h4het/lesswatch:latest
```

## Storage and memory

| Container path | Contents |
| --- | --- |
| `/app/data` | Accounts, configuration, and application state. |
| `/app/downloads` | Downloaded media and working files. |

The Compose setup persists both directories on the host and supports `PUID`, `PGID`, and `TZ`. Back them up before replacing a server. Its Docker socket mount enables Neko lifecycle control and grants powerful host access; use a host you control.

For a 4 GB VM, Neko defaults to a 2.5 GiB RAM cap and a 3.5 GiB RAM-plus-swap cap. The app image cannot add host swap: use the installer or `sudo bash scripts/ensure-memory.sh`. A 2 GB host needs lower Neko limits; see [small VPS settings](https://github.com/hetcharusat/lesswatch#small-vps-settings). Swap reduces memory-exhaustion risk but can stall playback under sustained pressure.

## Update and check health

```bash
docker compose pull watch-together
docker compose up -d --no-build --no-deps watch-together
docker compose ps
curl -fsS http://localhost:3000/api/health
```

The app image includes a Docker health check. The build badge reports GitHub Actions status; it does not report uptime of your server. Keep the checkout's Compose/configuration files updated as well as the image.

For troubleshooting and bug reports, visit [the project repository](https://github.com/hetcharusat/lesswatch#troubleshooting).
