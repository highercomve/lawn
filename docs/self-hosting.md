# Self-hosting with Docker

cutroom has three parts, and none of them needs Vercel:

| Part          | What it is                                                                                             | In the Docker stack                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Web app       | A static SPA (TanStack Start in SPA mode, prerendered marketing pages)                                 | `web`: nginx serving `dist/client`                                     |
| Backend       | [Convex](https://convex.dev): database, server functions, realtime subscriptions, crons, HTTP webhooks | `convex-backend` + `convex-dashboard` (the open-source Convex backend) |
| Video storage | Any S3-compatible API                                                                                  | `s3`: SeaweedFS, bucket `videos`                                       |

Mux (encoding/playback), Clerk (auth) and Polar (billing) stay hosted services.

## What Convex is

Convex is the backend and the database in one. The code in `convex/` is
TypeScript that runs **on the Convex server**, not in the browser:

- `schema.ts` defines the tables (teams, projects, videos, comments, share links...).
- Queries read data. The browser subscribes to them over a WebSocket, and they
  re-run and push new results whenever the data changes. That is why comments,
  presence and upload progress update live without polling.
- Mutations write data in transactions. Actions call outside services
  (S3, Mux, Polar). `crons.ts` runs periodic jobs, and `http.ts` exposes the webhooks.

You don't build Convex code into a server yourself: `convex deploy` uploads it
to a Convex backend, which runs it. That backend is either Convex Cloud
(what `bun run dev:cloud` and the Vercel setup use) or the open-source backend,
a single Docker container that stores data in SQLite or Postgres. The Docker
stack uses the open-source backend.

## Run it locally

Requirements: Docker with Compose v2, and [bun](https://bun.sh) (used to deploy
the Convex functions).

1. `cp .env.example .env.local` and set at least `VITE_CLERK_PUBLISHABLE_KEY`
   (and `CLERK_SECRET_KEY`). Polar and Mux keys are optional for a first run.
2. `bun run docker:up`

That starts the backend and storage, creates the bucket, generates a Convex
admin key, sets the backend's environment variables from `.env.local`
(+ `.env.convex.local`), deploys `convex/`, runs migrations, then builds and
starts the web app:

| URL                      |                                                                   |
| ------------------------ | ----------------------------------------------------------------- |
| http://localhost:8080    | cutroom                                                           |
| http://localhost:6791    | Convex dashboard (data, logs, functions, env vars)                |
| http://127.0.0.1:3210    | Convex API                                                        |
| http://127.0.0.1:3211    | Convex HTTP actions (`/polar/events`, `/webhooks/mux`, `/health`) |
| http://s3.localhost:8333 | S3 API (access key `cutroom`, secret `cutroom-local-secret`)      |

Other commands:

- `bun run docker:deploy` — redeploy `convex/` and its env vars after changes.
- `bun run docker:logs` — follow all logs.
- `bun run docker:down` — stop (data is kept in Docker volumes).
- `bun run docker:reset` — stop and delete all data.

Generated state (admin key, ports) lives in `.env.docker` (git-ignored). With
it, plain Compose works too: `docker compose --env-file .env.docker ps`.

Ports can be changed on the first `docker:up`, e.g.
`WEB_PORT=8095 CONVEX_DASHBOARD_PORT=6792 bun run docker:up`.

### Limits of the local stack

- **Video processing needs Mux, and Mux must be able to download the upload.**
  Uploads work against the bundled storage, but Mux fetches the file from a
  signed S3 URL, and `s3.localhost` is not reachable from the internet. To get
  playable videos locally, either expose the storage through a tunnel, or use a
  real bucket, such as a DigitalOcean Space (see below): put its `S3_*`
  settings in `.env.local`, run `bun run s3:setup`, then
  `DOCKER_EXTERNAL_S3=1 bun run docker:up`.
- **Webhooks** (Polar, Mux) can't reach `127.0.0.1`. Mux status is also
  reconciled by a cron every minute, so processing finishes without them.
  Polar billing needs a tunnel to `127.0.0.1:3211/polar/events`; opening the
  team settings page also re-syncs the subscription from Polar.
- Without the `POLAR_*` variables billing is off: checkout shows an error.
- The storage host name must be `s3.localhost:8333`, because the browser and
  the backend have to reach S3 under the same signed host.

## Production

The same pieces work on any server or platform:

- **Web:** `docker build --build-arg VITE_CONVEX_URL=https://api.example.com
--build-arg VITE_CLERK_PUBLISHABLE_KEY=pk_live_... .` and run the image, or
  `bun run build` and serve `dist/client` from any static host with a fallback
  to `/_shell.html` (see `docker/nginx.conf`).
- **Backend:** Convex Cloud, or the self-hosted backend behind HTTPS with
  `CONVEX_CLOUD_ORIGIN` / `CONVEX_SITE_ORIGIN` set to its public URLs and
  `CONVEX_POSTGRES_URL` pointing at Postgres. Deploy functions with
  `CONVEX_SELF_HOSTED_URL=... CONVEX_SELF_HOSTED_ADMIN_KEY=... bunx convex deploy`.
  See the [self-hosting guide](https://github.com/get-convex/convex-backend/tree/main/self-hosted).
- **Storage:** any S3-compatible service (DigitalOcean Spaces, AWS S3,
  Cloudflare R2, Backblaze B2, Wasabi, SeaweedFS...). Set the `S3_*` variables
  on the Convex backend and run `bun run s3:setup` once. Mux must be able to
  reach the endpoint.

## Deploy to one server

`bun run deploy` (`scripts/deploy-prod.sh`) deploys to any Linux server with
Docker and SSH access. The web image is built on your machine and pushed over
SSH, so the server never builds anything (2 GB of RAM is enough; the stack
uses about 250 MB idle).

1. `cp .env.production.example .env.production.local` and fill it in: the
   server (`DEPLOY_HOST`), the domain (`APP_DOMAIN`), Clerk, S3 storage, Mux
   and Polar.
2. Point DNS at the server: one A record for `APP_DOMAIN`. Everything is
   served from that domain: the web app, the Convex API under `/api/` and
   the HTTP actions (webhooks) under `/http/` and the MCP server under `/mcp`.
3. `bun run deploy`

It uploads `deploy/docker-compose.prod.yml` and `deploy/Caddyfile` to
`/opt/cutroom` and starts the Convex backend. Then it pushes the Convex env
vars and functions through an SSH tunnel (the backend's admin port is never
exposed) and starts the data migrations, which go on in the background. The web
app, the MCP server and Caddy (automatic HTTPS) come last, so new pages never
call functions that don't exist yet. The MCP server image is built on your
machine like the web one and is served at `https://APP_DOMAIN/mcp`; see
[mcp.md](mcp.md).

Every deploy runs `bun run check` first and stops if it fails. In an emergency,
`SKIP_CHECKS=1 bun run deploy` ships without it.

Until a new migration has finished, the pages that need its data may be slower
or miss older items. The deploy waits up to a minute for them and says why one
failed. To see how far they are later, and to start failed ones again:

- `bun run deploy run migrations:status`: each one should end with
  `"state": "success"`.
- `bun run deploy run migrations:runAll`: finished ones are skipped, the others
  go on where they stopped. They run one after another, so a failed one also
  holds up those after it. Its `"error"` in the status says why it failed.

Afterwards:

- `bun run deploy web` / `bun run deploy mcp` / `bun run deploy convex` —
  redeploy one part.
- `bun run deploy dashboard` — Convex dashboard at http://127.0.0.1:6791
  through an SSH tunnel (admin key in `.env.production.state`).
- `bun run deploy logs`, `bun run deploy ssh`.

Back up the server's `cutroom_convex-data` Docker volume (or point
`CONVEX_POSTGRES_URL` at a managed Postgres): it holds the whole database.

## Storage on DigitalOcean Spaces

1. In the DigitalOcean control panel, create a Space (e.g. `cutroom-videos`) in
   a region near your users, with **file listing restricted** (private). Leave
   the CDN off: videos are streamed by Mux, and uploads/downloads use signed URLs.
2. Under **API → Spaces Keys**, create a key limited to that Space with read
   and write access.
3. Put the settings in `.env.local` (for `s3:setup` and `docker:up`) and on the
   Convex deployment (`bunx convex env set ...` or the dashboard):

   ```bash
   S3_ENDPOINT=https://fra1.digitaloceanspaces.com   # your region's endpoint
   S3_REGION=fra1
   S3_BUCKET_NAME=cutroom-videos
   S3_ACCESS_KEY_ID=DO00...
   S3_SECRET_ACCESS_KEY=...
   ```

4. Apply the CORS rules browsers need for direct uploads, limited to your
   app's origins:

   ```bash
   S3_CORS_ORIGINS=https://cutroom.devcrowd.it bun run s3:setup
   ```

Uploads go from the browser straight to the Space in parts of up to 75 GiB per
video. The backend only signs URLs, and Mux downloads each original from the
Space to encode it. The originals stay in the Space for downloads.
