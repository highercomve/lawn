# cutroom MCP: a review bridge for AI agents

Status: phase 1 is built (this branch). Phases 2 to 5 are planned below.

## Purpose

cutroom's MCP server is a **review bridge**. An AI agent connected to it can:

1. read the notes people left on a video,
2. look at the exact frame each note is about,
3. reply to notes and resolve them,
4. upload a fixed cut as a new version of the video.

It does **not** edit video. cutroom stores rendered exports, not editing
projects, so there is nothing in cutroom for an agent to edit. Editing happens
in the agent's own tools: ffmpeg, Remotion, DaVinci Resolve scripting,
ghostreel, or whatever generated the video in the first place. cutroom's job is
to carry the feedback to the agent and the result back to the team.

## Architecture

```
 Claude Code / any MCP client
        │  POST https://<domain>/mcp   Authorization: Bearer cr_live_...
        ▼
      Caddy ──/mcp──▶  cutroom-mcp (Bun, @modelcontextprotocol/sdk, ffmpeg)
                          │ 1. POST /http/agent/token {apiKey} → 10 min ES256 JWT (cached)
                          │ 2. POST /api/query|action  Authorization: Bearer <JWT>
                          ▼
                       Convex backend ──▶ S3 bucket (presigned URLs only)
```

- **`cutroom-mcp`** is a Bun service in `mcp/`, one more container in the
  production compose file, served at `https://<domain>/mcp`. It uses the
  official `@modelcontextprotocol/sdk` over **Streamable HTTP**, stateless: a
  new server object per request, JSON responses, no sessions. It holds no
  database and no secrets.
- **Identity is forwarded, not re-implemented.** The service trades the user's
  credential for a short-lived ES256 JWT, signed by Convex with the same key and
  issuer as the desktop app's tokens (`convex/accessTokens.ts`), and calls
  Convex with it. Every existing access check (`requireVideoAccess`, team
  roles, ...) runs as that user. The service can't see more than the user can.
- **ffmpeg runs in the container** to cut frames. It only opens URLs that came
  from cutroom's own playback/download actions, over http(s), with the protocol
  whitelist `http,https,tcp,tls,crypto`; agent input never becomes a URL.
- **Big files never pass through MCP.** Uploads (phase 3) use presigned
  multipart URLs: the tool hands the agent URLs, the agent PUTs the parts
  straight to the bucket.

### Where limits are enforced

Anyone holding a key can call `/http/agent/token` and then the Convex API
directly, skipping the MCP service. So limits live **in Convex**, not only in
the service (`convex/functions.ts`, `convex/agentScopes.ts`):

- Convex passes custom JWT claims through on `ctx.auth.getUserIdentity()`
  (verified against a real backend, not only convex-test). Agent tokens carry
  `kind: "agent"`, `scope: "comments:read ..."` and `key_id`.
- All public mutations and actions are built from the wrappers in
  `functions.ts` (ESLint forbids importing the raw builders). The default
  wrappers **refuse every agent token**. A function is opened to agents by an
  explicit opt-in builder: phase 1 has `agentReadAction`, used by exactly four
  read-only actions (`getPlaybackSession`, `getPlaybackUrl`,
  `getOriginalPlaybackUrl`, `getDownloadUrl`). Write tools (phase 2 on) get
  builders that also check the token's scope (`comments:write`,
  `versions:write`), so a `comments:write` key can add comments but not delete a
  video.
- Queries are open to any agent token: reading is what a key is for, and each
  query still checks the user's access. The read scope is therefore not
  fine-grained per query.
- Fail closed: a token from cutroom's issuer with neither the agent marker nor a
  desktop session id is treated as an agent with no scopes.
- Keys and desktop tokens can't manage credentials: `apiKeys:create|list|revoke`
  and the desktop session functions refuse tokens from cutroom's own issuer.

## Auth

### Phase 1: personal API keys

- Created in **Settings > API keys** with a name and scopes. The key is
  `cr_live_` + 32 random bytes in base64url, shown once, stored as a SHA-256
  hash (`apiKeys` table) with a display prefix (`cr_live_ab12…`), `lastUsedAt`
  and `revokedAt`. Up to 20 active keys per user.
- A client sends `Authorization: Bearer cr_live_…`. Without it the MCP
  endpoint answers 401 with a `WWW-Authenticate` header that links to the help
  page at `/mcp`.
- `POST /http/agent/token {apiKey}` returns `{accessToken, expiresIn: 600}`.
  Revoking a key stops new tokens at once; tokens already issued live at most
  10 minutes.

### Phase 4: OAuth 2.1, so cutroom works as a claude.ai connector

Remote connectors (claude.ai and others) can't paste a header; they run OAuth.
The MCP server becomes an OAuth **resource server** and cutroom the
**authorization server**:

- `GET /.well-known/oauth-protected-resource` (RFC 9728) on the MCP origin,
  naming the authorization server and the supported scopes; the 401 carries
  `WWW-Authenticate: Bearer resource_metadata="…"`.
- `GET /.well-known/oauth-authorization-server` (RFC 8414): `authorization_endpoint`,
  `token_endpoint`, `registration_endpoint`, `code_challenge_methods_supported: ["S256"]`.
  Caddy routes `/.well-known/oauth-*` to the service.
- **Authorization code + PKCE (S256 only)**, no implicit grant, redirect URIs
  matched exactly (https, or loopback for local clients), `resource` indicator
  (RFC 8707) bound to the MCP origin.
- **Client registration**: dynamic client registration (RFC 7591, rate limited)
  and client ID metadata documents (an https `client_id` URL that serves the
  client's metadata). Both, because clients differ.
- **Consent screen: reuse `/desktop/link`.** `/oauth/authorize` renders the same
  approval card the desktop sign-in uses (generalised from
  `app/routes/-desktop-link.tsx`): who is asking (client name, redirect host),
  which scopes, Approve/Deny, on the website only. Approving calls a Convex
  mutation that stores a single-use, short-lived authorization code (hashed)
  bound to client, redirect URI, PKCE challenge and scopes.
- **Token issuer: reuse it.** `/http/oauth/token` exchanges code + verifier for
  the same kind of ES256 agent token (`kind: "agent"`, `scope`), plus a rotating
  refresh token stored as a hash like `desktopSessions`. The grant shows up in
  the same settings list as API keys and is revocable there.

### Scopes

| Scope            | Allows                                                      | Phase |
| ---------------- | ----------------------------------------------------------- | ----- |
| `comments:read`  | Read projects, videos, comments, frames, download links.    | 1     |
| `comments:write` | Add comments, reply, resolve/reopen, set workflow status.   | 2     |
| `versions:write` | Start and complete version uploads, link notes to versions. | 3     |

Phase 1 creates only `comments:read`: the website and `apiKeys:create` refuse the
others until a function that honours them exists.

## Tools

### Read (phase 1, built)

| Tool               | Notes                                                                                          |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| `list_projects`    | Teams and projects; folders nest (`maxDepth`, 200 folder cap).                                 |
| `list_videos`      | `{projectId}`: latest versions, status, workflow status, comment counts; subfolders.           |
| `get_video`        | `{videoId}`: title, duration, status, workflow status, open note count, versions.              |
| `list_comments`    | `{videoId, status: open\|resolved\|all}`: threads with seconds and m:ss, author, guest flag.   |
| `get_inbox`        | `{limit?, since?}`: wraps `comments:inbox`.                                                    |
| `get_frame`        | `{videoId, timestampSeconds}`: JPEG image block, max 1280 px wide, validated against duration. |
| `get_frames`       | `{videoId, fromSeconds, toSeconds, count ≤ 6}`.                                                |
| `get_download_url` | `{videoId}`: 10 minute presigned link to the original.                                         |

All are marked read-only. Errors come back as tool errors that say what to do
("That id isn't valid. Copy ids exactly as list_projects returned them.").

### Write (phase 2)

`add_comment {videoId, text, timestampSeconds}`, `reply {commentId, text}`,
`resolve {commentId}` (and reopen), `set_status {videoId, status}`. Comments an
agent writes are labelled (see Guardrails).

### Versions (phase 3)

`start_version_upload {videoId, filename, fileSize, contentType}` returns
presigned multipart part URLs through the existing `initiateVideoUpload` /
`signUploadParts` machinery; `complete_version_upload {uploadId, parts}`
finishes it and creates a **draft** version. Optional `addressesCommentIds` links
notes to the version for the replies.

### Prompt

`address_review_notes {videoId}` walks the fix loop below. In phase 1 it can
only read, so it ends with a plan the user approves; from phase 5 it carries on
to fixing, uploading and replying.

## The fix loop

1. **Read the notes**: `get_video`, `list_comments status=open`.
2. **Pull the frames**: `get_frame` at each note's timestamp (`get_frames` for a
   stretch), and say what is on screen.
3. **Triage** each note into one of three groups:
   - fixable **on the render** (ffmpeg: trim, crop, colour, audio level,
     burn-in text, speed),
   - fixable **in a generated project** (Remotion, Resolve scripting,
     ghostreel: change the source, re-render),
   - **needs a human** (taste, missing footage, unclear or conflicting notes).
4. **Plan** and show it. Until phase 3 the loop stops here and a person
   approves; afterwards the agent may go on.
5. **Fix** with the agent's own tools.
6. **Upload a draft version** (`start_version_upload`, PUT parts,
   `complete_version_upload`).
7. **Reply per note**, linking the version ("Logo is now 20% larger in v4"),
   and leave the "needs a human" notes open with a question.

A person looks at the draft and approves it before it reaches the client.

## Guardrails

- **AI comments are labelled.** Comments get `authorKind: "agent"` and an
  `agentName` (from the key's name), shown with a badge in the player and in
  exports. Agents can't pass as a person.
- **AI replies are team-only by default.** A new `visibility: "team"` on comments;
  guests on share links don't see them until a member publishes them.
- **A human approves before a version reaches the client.** Agent uploads are
  `draft` versions, hidden from share links and public watch pages until a
  member approves.
- **No bulk resolve without approval.** `resolve` takes one comment; resolving
  several at once, or all of a video's notes, needs an explicit confirmation
  from a person in the web app.
- **Per-key scopes**, enforced in Convex as above.
- **Audit log.** An `agentActions` table (key, user, tool, target, time) written
  by every agent mutation; shown on the key's settings page.
- **Rate limits.** Phase 1: per-key requests per minute and ffmpeg concurrency
  in the service. Later: per-key limits on Convex writes through the existing
  rate-limiter component.
- **Daily upload cap** per key and per team. Uploaded versions **count toward the
  team's storage on its plan**, like any upload.

## Phases

| Phase | Scope                                                                                                   | Estimate |
| ----- | ------------------------------------------------------------------------------------------------------- | -------- |
| 1     | Service, API keys, scope enforcement in Convex, read tools, `get_frame(s)`, deploy plumbing. **Built.** | 2-3 days |
| 2     | Write tools with AI labels (`authorKind`, badge), team-only replies, audit log, write-scope builders.   | 1-2 days |
| 3     | Versions: presigned multipart upload tools, draft/approval step, linking notes to versions.             | 2-3 days |
| 4     | OAuth 2.1 for claude.ai: metadata, DCR/CIMD, PKCE, consent screen, token + refresh.                     | 2 days   |
| 5     | Fix-loop recipes: prompts and docs for ffmpeg, Remotion, Resolve scripting and ghostreel.               | 1-2 days |

## Open decisions

| Question                                 | Default chosen                                                                                        |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| API keys or OAuth first?                 | **API keys first.** They work with Claude Code today; OAuth only matters for claude.ai (phase 4).     |
| Who sees an agent's replies?             | **Team only** until a member publishes them. Clients never see unreviewed AI text.                    |
| Should cutroom fix videos on the server? | **No server-side auto-fixes for now.** The agent fixes with its own tools; cutroom stays a bridge.    |
| Which render do frames come from?        | **The review rendition** (what reviewers watched), falling back to the original file.                 |
| Per-query read scopes?                   | **No.** `comments:read` covers every query the user can run; revisit if keys get shared more widely.  |
| OAuth client registration                | **Both** DCR and client ID metadata documents.                                                        |
| Does a key belong to a user or a team?   | **A user.** It acts as that person with their roles. Team-owned keys would need their own role model. |
| CORS for browser-based MCP clients       | **Off.** claude.ai connectors call server to server; add it only if a browser client needs it.        |

## What phase 1 ships

- `convex/apiKeys.ts`, `agentHttp.ts`, `agentScopes.ts`, `accessTokens.ts`;
  `apiKeys` table; scope enforcement in `functions.ts`; tests in
  `convex/apiKeys.vitest.ts`.
- Settings > API keys (`src/components/ApiKeysSection.tsx`).
- `mcp/`: the service, its tests, Dockerfile and README.
- `deploy/` (compose service, Caddy route) and `scripts/deploy-prod.sh`
  (`deploy`, `web` and `mcp` build and ship the `cutroom-mcp` image).
