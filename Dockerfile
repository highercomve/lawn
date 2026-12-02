# Builds the cutroom web app (a static SPA) and serves it with nginx.
# VITE_* values are inlined into the bundle at build time, so they are build
# args, not runtime env vars: rebuild the image when they change.

FROM oven/bun:1.4.0 AS build
WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .

ARG VITE_CONVEX_URL
ARG VITE_CONVEX_SITE_URL
ARG VITE_CLERK_PUBLISHABLE_KEY
ENV VITE_CONVEX_URL=$VITE_CONVEX_URL \
    VITE_CONVEX_SITE_URL=$VITE_CONVEX_SITE_URL \
    VITE_CLERK_PUBLISHABLE_KEY=$VITE_CLERK_PUBLISHABLE_KEY

RUN for v in VITE_CONVEX_URL VITE_CLERK_PUBLISHABLE_KEY; do \
      eval "val=\$$v"; \
      if [ -z "$val" ]; then echo "$v build arg is required" >&2; exit 1; fi; \
    done
RUN bun run build

FROM nginx:1.27-alpine
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist/client /usr/share/nginx/html
EXPOSE 80
