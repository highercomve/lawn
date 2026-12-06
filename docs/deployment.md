# Deployment

The web app is a static SPA, so it runs on any host. Pick one:

- **Docker / your own servers:** see [Self-hosting](self-hosting.md) (web,
  self-hosted Convex and S3 storage with Docker Compose).
- **Vercel + Convex Cloud:** below.

## Deploying to Vercel (with Convex)

This repo is configured so Vercel runs:

```bash
bun run build:vercel
```

`build:vercel` runs Convex deployment first, then runs the app build via Convex:

```bash
bunx convex deploy --cmd 'bun run build' --cmd-url-env-var-name VITE_CONVEX_URL
```

Required Vercel environment variable:

- `CONVEX_DEPLOY_KEY` (create a production deploy key in Convex and add it in Vercel project settings)
