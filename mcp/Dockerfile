# cutroom MCP server: Bun + ffmpeg (to cut frames out of videos), non-root.
# Build from this directory: docker build -t cutroom-mcp mcp
#
# Runtime settings (see mcp/README.md):
#   CONVEX_URL   Convex API origin, e.g. http://convex-backend:3210   (required)
#   PUBLIC_URL   https://<your domain>, used in help text and links
#   PORT         default 3000

FROM oven/bun:1.4.5-alpine
RUN apk add --no-cache ffmpeg

WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY src ./src

ENV NODE_ENV=production \
    PORT=3000
# The image's built-in unprivileged user.
USER bun
EXPOSE 3000
CMD ["bun", "run", "src/index.ts"]
