# Contributing to LESSWATCH

Keep changes focused and explain the user-visible behavior they address. Include the checks you ran and any limitations.

## Develop locally

Use Node.js 22 and install both dependency sets:

```bash
npm ci
npm --prefix client ci
cp .env.example .env
npm run dev
```

In a second terminal, run `npm --prefix client run dev`. The frontend proxies API and WebSocket requests to the backend on port 3000. FFmpeg, aria2, and yt-dlp must be installed for local media processing; Docker includes them in its runtime image.

## Verify a change

```bash
npm test
npm --prefix client run build
```

The frontend build writes to `public/`. Generated `public/assets/` and `public/index.html` are intentionally ignored. The Docker build compiles a fresh frontend without relying on files from a developer's machine.

For playback, chat, voice, camera, or shared-browser changes, also use two browser sessions. Report browser/device details and relevant network conditions. Keep existing synchronization behavior unless the change explicitly addresses it.

For deployment changes, validate Compose and shell syntax on Linux:

```bash
docker compose --profile neko --profile caddy config -q
bash -n install.sh deploy.sh scripts/ensure-docker.sh scripts/ensure-memory.sh
```

## Repository conventions

- Keep application source in `client/`, `server.js`, `extension/`, `mobile/`, and `scripts/`.
- Keep deployment and architecture documentation in `docs/`.
- Keep lockfiles, regression tests, required static assets, and license notices tracked.
- Keep credentials, account data, downloads, profiles, generated bundles, caches, and machine-specific agent tooling out of Git. Local copies may remain on your machine.
- Do not rewrite published Git history as part of routine cleanup. Removing a tracked file does not erase its older versions.

## Docker publication

The **Docker image** workflow runs source tests, builds an AMD64 image, checks its runtime tools and health endpoint, then publishes AMD64 and ARM64 images to `h4het/lesswatch`.

The **Docker Hub overview** workflow publishes `docs/dockerhub.md` independently. It uses `DOCKERHUB_TOKEN`; Docker Hub may require a personal access token with Read, Write, and Delete scope for repository-description updates. Do not place credentials in files or workflow logs.

Badges in the README link to their workflows. They describe CI results; deployment health is available through `/api/health` and `docker compose ps`.
