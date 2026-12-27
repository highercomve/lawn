# Setup

## Development

Install dependencies:

```bash
bun install
```

Run app + Convex locally:

```bash
bun run dev
```

Or run the whole stack in Docker (self-hosted Convex + S3 storage), see
[Self-hosting](self-hosting.md):

```bash
bun run docker:up
```

Run only the web app:

```bash
bun run dev:web
```

## Build / Run

```bash
bun run build
bun run start
```

## Quality checks

```bash
bun run typecheck
bun run lint
```

## Environment variables

Copy `.env.example` to `.env.local` and fill it in — it lists every variable,
grouped by section (convex, clerk, polar, mux, storage, autumn, chunkify).

- Root `.env.example` — local dev env (client `VITE_*` vars + secrets that
  `bun run dev` seeds into the local Convex deployment).
- `convex/.env.example` — the Convex **deployment** env vars to set in the
  dashboard or via `npx convex env set` for cloud/prod.

Polar webhook endpoint (subscription events, see `convex/http.ts`):

- `https://<your-deployment>.convex.site/polar/events`

## Review video processors and project assets

Use **Upload review video** to publish an edited cut for review. Use **Assets**
for raw footage, audio, graphics, or other project files. Raw assets go directly
to S3-compatible storage without encoding, count toward the team's storage
allowance, and can be downloaded by project members. The asset upload limit is
5 GiB per file.

Keep the S3-compatible bucket private. Browser uploads need PUT and Content-Type
CORS access. Review playback needs GET CORS access on the bucket, including
Range requests if your browser issues them.

Set `VIDEO_PROCESSOR` on the Convex deployment to `mux`, `coconut`, or
`chunkify`. The setting applies to new review processing attempts. In-flight
jobs continue using their original provider, and published videos keep their
existing playback references. Keep each provider's credentials available while
its jobs are still running.

Coconut and Chunkify require a stable `REVIEW_MEDIA_SIGNING_KEY`. Generate it
with `openssl rand -hex 32`. Their output goes in `review-output/` in the
same private bucket as `S3_BUCKET_NAME`. Convex authorizes the playback session
and serves playlists. The browser receives short-lived S3 URLs for media files.

- **Coconut** uses `COCONUT_API_KEY`, `COCONUT_B2_BUCKET_ID`,
  `COCONUT_B2_KEY_ID`, and `COCONUT_B2_APPLICATION_KEY`. Give the B2
  application key access to the output prefix. It submits HLS and poster jobs,
  then polls Coconut's authenticated Jobs API for completion.
- **Chunkify** uses `CHUNKIFY_PROJECT_ACCESS_TOKEN` and `CHUNKIFY_STORAGE_ID`.
  Connect the same B2 bucket as external storage with an empty output base
  prefix and public access disabled. Restrict the storage key to
  `review-output/`. Cutroom polls the Assets API and keeps previews private.

- **Mux** plays videos from a public address without an expiry date. The address
  is only given to people who may watch, but one who has it can keep using it
  after a share link is revoked. Deleting the video deletes it at Mux too.
  Coconut and Chunkify don't have this limit, so prefer them for private work.

A processor must be able to reach the presigned source URL and the bucket must
accept its output. Test both providers on short review clips before changing the
production default. If a submission response is lost, Cutroom keeps the attempt
and original in place. Check the provider dashboard for the attempt's output
path before retrying or attaching the existing job ID.

### Local upload smoke test

With FFmpeg installed, start a disposable SeaweedFS S3 endpoint:

```bash
docker run --rm -d --name cutroom-upload-smoke-s3 -p 127.0.0.1:18333:8333 \
  chrislusf/seaweedfs:4.56 server -dir=/data -ip.bind=0.0.0.0 -s3 -s3.port=8333
CUTROOM_TEST_S3_ENDPOINT=http://127.0.0.1:18333 bunx vitest run convex/uploadFlows.vitest.ts
docker stop cutroom-upload-smoke-s3
```

The test generates an MP4, uploads it through the review actions for each
provider, and checks the signed HLS playlist, segment, and poster. It then
uploads the same MP4 and a text file as raw assets and checks their exact
download bytes and that neither triggered a provider request. Provider API
responses are simulated. S3 transfers are real.
