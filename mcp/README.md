# cutroom MCP server

Lets AI agents (Claude Code, or any MCP client) read the review notes on your
cutroom videos and look at the exact frame each note is about. Phase 1 is
read-only. The whole plan, including replying and uploading fixed cuts, is in
[docs/mcp.md](../docs/mcp.md).

## Connect Claude Code

1. In cutroom, open **Settings > API keys** and create a key (scope
   `comments:read`). Copy it: you won't see it again.
2. Add the server:

   ```bash
   claude mcp add --transport http cutroom https://cutroom.devcrowd.it/mcp \
     --header "Authorization: Bearer cr_live_..."
   ```

3. Ask Claude something like "list my cutroom projects" or run the prompt
   `address_review_notes` with a video id.

Other clients: the endpoint is `https://<your domain>/mcp` (Streamable HTTP,
stateless) and the key goes in an `Authorization: Bearer cr_live_...` header.
Opening the URL in a browser shows these instructions.

A key acts as you: it sees the teams and projects you can see, nothing more.
Revoke it any time in Settings; agents using it lose access within 10 minutes.

## Tools

| Tool               | What it does                                                                      |
| ------------------ | --------------------------------------------------------------------------------- |
| `list_projects`    | Your teams and their projects (folders nest).                                     |
| `list_videos`      | The videos and subfolders of a project.                                           |
| `get_video`        | Title, duration, status, workflow status, open note count, versions.              |
| `list_comments`    | Review notes as threads, with timestamps as seconds and m:ss, author, guest flag. |
| `get_inbox`        | Open notes by other people across all your projects, newest first.                |
| `get_frame`        | The frame at a time, as a JPEG (at most 1280 px wide).                            |
| `get_frames`       | Up to 6 frames spread between two times.                                          |
| `get_download_url` | A 10 minute link to the original file.                                            |

Prompt: `address_review_notes {videoId}` walks the fix loop and ends with a plan
for you to approve.

## Settings

| Variable                      | Default            | Meaning                                                         |
| ----------------------------- | ------------------ | --------------------------------------------------------------- |
| `CONVEX_URL`                  | required           | Convex API origin, e.g. `http://convex-backend:3210`.           |
| `CONVEX_SITE_URL`             | `$CONVEX_URL/http` | Where Convex serves HTTP actions (the `/agent/token` endpoint). |
| `PUBLIC_URL`                  | from the request   | Public origin, used in help text and links.                     |
| `PORT`                        | `3000`             |                                                                 |
| `FFMPEG_PATH`                 | `ffmpeg`           |                                                                 |
| `FFMPEG_CONCURRENCY`          | `3`                | ffmpeg processes at once.                                       |
| `FFMPEG_TIMEOUT_MS`           | `30000`            | Per frame, and at most as long again waiting for a free ffmpeg. |
| `MAX_FRAME_BYTES`             | `3145728`          | A larger frame is refused.                                      |
| `RATE_LIMIT_PER_MINUTE`       | `120`              | Requests per key.                                               |
| `SIGN_IN_FAILURES_PER_MINUTE` | `20`               | Rejected keys per client address, then 429.                     |

The Convex deployment needs `DESKTOP_APP_ORIGIN` and `DESKTOP_JWT_PRIVATE_JWK`
set (the same pair the desktop app's sign-in uses; see
`.env.production.example`). Without them `/http/agent/token` answers 503.

## How it works

The service holds no secrets and no database. For every request it takes the
API key from the `Authorization` header, trades it at Convex's
`POST /http/agent/token` for a 10 minute access token (cached in memory by the
key's hash until a minute before it expires, evicted if Convex answers 401),
and calls Convex's HTTP API with that token. Convex therefore applies the
same access checks as the website, and refuses every write from these tokens
(`convex/functions.ts`), whatever this service does.

Frames: `get_frame` asks Convex for a playable URL (the review rendition, else
the original file), then runs `ffmpeg -ss <t> -i <url> -frames:v 1`. ffmpeg
only ever opens URLs that cutroom's own actions returned, never one an agent
typed, and only over http(s).

## Develop

```bash
cd mcp
bun install
CONVEX_URL=http://127.0.0.1:3210 bun run dev      # http://localhost:3000/mcp
bun test
bun run typecheck
```

Try a running server with the official MCP client:

```bash
MCP_URL=http://127.0.0.1:3000/mcp CUTROOM_API_KEY=cr_live_... bun run scripts/smoke.ts
MCP_URL=... CUTROOM_API_KEY=... bun run scripts/smoke.ts get_frame '{"videoId":"...","timestampSeconds":12}'
```

Or use the MCP Inspector: `npx @modelcontextprotocol/inspector`, transport
"Streamable HTTP", URL `.../mcp`, header `Authorization: Bearer cr_live_...`.

Docker: `docker build -t cutroom-mcp mcp`. In production it runs next to the
Convex backend and is routed at `/mcp` by Caddy (`deploy/`). Deploy it with
`bun run deploy mcp`.
