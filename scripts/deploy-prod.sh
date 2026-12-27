#!/usr/bin/env bash
#
# Deploy cutroom to a single server running Docker: builds the web and MCP
# server images on THIS machine, pushes them over SSH, starts the stack (Convex
# backend, web, MCP server, Caddy) and deploys the Convex functions through an
# SSH tunnel.
#
#   scripts/deploy-prod.sh [deploy]   everything (server stack, functions, web, mcp)
#   scripts/deploy-prod.sh web        rebuild + push the web app only
#   scripts/deploy-prod.sh mcp        rebuild + push the MCP server only
#   scripts/deploy-prod.sh convex     push env vars + Convex functions only
#   scripts/deploy-prod.sh dashboard  open the Convex dashboard via SSH tunnel
#   scripts/deploy-prod.sh teams      list teams and their billing state
#   scripts/deploy-prod.sh funnel     every signup, how far they got, who is stuck
#   scripts/deploy-prod.sh comp <team-slug> <basic|pro|studio|none> [note] [until]
#                                     give a team a plan without payment, optionally until a date
#   scripts/deploy-prod.sh run <module:function> [json-args]   run an (internal) Convex function
#   scripts/deploy-prod.sh cli <convex args...>   any Convex CLI command against prod (e.g. env list)
#   scripts/deploy-prod.sh logs       follow the server logs
#   scripts/deploy-prod.sh ssh        shell on the server
#
# Config: .env.production.local (see .env.production.example). The generated
# Convex admin key is kept in .env.production.state. Both are git-ignored.
#
set -euo pipefail
cd "$(dirname "$0")/.."

CONFIG=.env.production.local
STATE=.env.production.state
REMOTE_DIR=/opt/cutroom
TUNNEL_PORT="${TUNNEL_PORT:-13210}"

log() { printf '\033[1m[deploy]\033[0m %s\n' "$*"; }
die() { printf '[deploy] ERROR: %s\n' "$*" >&2; exit 1; }

[ -f "$CONFIG" ] || die "no $CONFIG. Copy .env.production.example and fill it in."

cfg() {
  grep -E "^$1=" "$CONFIG" 2>/dev/null | tail -1 | cut -d= -f2- \
    | sed -E 's/[[:space:]]+#.*$//' | sed -E "s/^[\"'](.*)[\"']$/\1/" || true
}

DEPLOY_HOST="$(cfg DEPLOY_HOST)"
APP_DOMAIN="$(cfg APP_DOMAIN)"
SSH_KEY="$(cfg DEPLOY_SSH_KEY)"
[ -n "$DEPLOY_HOST" ] || die "set DEPLOY_HOST in $CONFIG"
[ -n "$APP_DOMAIN" ] || die "set APP_DOMAIN in $CONFIG"

SSH_OPTS=(-o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30)
[ -n "$SSH_KEY" ] && SSH_OPTS+=(-i "${SSH_KEY/#\~/$HOME}" -o IdentitiesOnly=yes)
remote() { ssh "${SSH_OPTS[@]}" "$DEPLOY_HOST" "$@"; }
remote_compose() { remote "cd $REMOTE_DIR && docker compose $*"; }

clerk_pk() {
  local pk
  pk="$(cfg VITE_CLERK_PUBLISHABLE_KEY)"
  [ -n "$pk" ] || die "set VITE_CLERK_PUBLISHABLE_KEY in $CONFIG"
  printf '%s' "$pk"
}

clerk_issuer() {
  local issuer host
  issuer="$(cfg CLERK_JWT_ISSUER_DOMAIN)"
  if [ -z "$issuer" ]; then
    host=$(clerk_pk | sed -E 's/^pk_(test|live)_//' \
      | { base64 -d 2>/dev/null || base64 -D 2>/dev/null; } | tr -d '$')
    [ -n "$host" ] || die "could not derive CLERK_JWT_ISSUER_DOMAIN; set it in $CONFIG"
    issuer="https://$host"
  fi
  printf '%s' "$issuer"
}

check_code() {
  if [ "${SKIP_CHECKS:-}" = 1 ]; then
    log "skipping the checks (SKIP_CHECKS=1)."
    return
  fi
  log "running the checks..."
  [ -d node_modules ] || bun install --frozen-lockfile
  bun run check || die "the checks failed, nothing was deployed. Fix them, or set SKIP_CHECKS=1 in an emergency."
}

wait_for_server() {
  log "waiting for the server to finish its first-boot setup..."
  for _ in $(seq 1 60); do
    if remote 'test -f /var/lib/cloud/instance/cutroom-ready && docker compose version' >/dev/null 2>&1; then
      return 0
    fi
    sleep 5
  done
  die "server not ready (cloud-init still running or Docker missing)."
}

# The image tags the server's stack currently runs (empty before the first deploy).
remote_env() {
  remote "grep -E '^$1=' $REMOTE_DIR/.env 2>/dev/null | cut -d= -f2- || true" 2>/dev/null || true
}

upload_stack() {
  local web_image="$1" mcp_image="$2"
  remote "mkdir -p $REMOTE_DIR"
  scp "${SSH_OPTS[@]}" -q deploy/docker-compose.prod.yml "$DEPLOY_HOST:$REMOTE_DIR/docker-compose.yml"
  scp "${SSH_OPTS[@]}" -q deploy/Caddyfile "$DEPLOY_HOST:$REMOTE_DIR/Caddyfile"
  printf 'APP_DOMAIN=%s\nWEB_IMAGE=%s\nMCP_IMAGE=%s\n' "$APP_DOMAIN" "$web_image" "$mcp_image" \
    | remote "umask 077 && cat > $REMOTE_DIR/.env"
}

# The commit, plus the time when the files in $1 differ from it (new files too).
source_tag() {
  local tag
  tag="$(git rev-parse --short HEAD)"
  [ -z "$(git status --porcelain -- "$1")" ] || tag="$tag-$(date +%Y%m%d%H%M%S)"
  printf '%s' "$tag"
}

build_and_push_web() {
  local tag image
  tag="$(source_tag .)"
  image="cutroom-web:$tag"
  log "building $image..."
  docker build --platform linux/amd64 \
    --build-arg VITE_CONVEX_URL="https://$APP_DOMAIN" \
    --build-arg VITE_CONVEX_SITE_URL="https://$APP_DOMAIN/http" \
    --build-arg VITE_CLERK_PUBLISHABLE_KEY="$(clerk_pk)" \
    -t "$image" . >/dev/null
  log "pushing $image to $DEPLOY_HOST..."
  docker save "$image" | gzip | remote 'gunzip | docker load' >/dev/null
  WEB_IMAGE="$image"
}

build_and_push_mcp() {
  local tag image
  tag="$(source_tag mcp)"
  image="cutroom-mcp:$tag"
  log "building $image..."
  docker build --platform linux/amd64 -t "$image" mcp >/dev/null
  log "pushing $image to $DEPLOY_HOST..."
  docker save "$image" | gzip | remote 'gunzip | docker load' >/dev/null
  MCP_IMAGE="$image"
}

start_backend() {
  log "starting the Convex backend..."
  remote_compose up -d --wait convex-backend >/dev/null
}

start_stack() {
  start_backend
  log "starting the stack on the server..."
  remote_compose up -d --remove-orphans >/dev/null
  # A running Caddy doesn't notice an updated Caddyfile on its own.
  remote_compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1 || true
  remote 'docker image prune -f >/dev/null; for repo in cutroom-web cutroom-mcp; do docker images "$repo" --format "{{.Tag}}" | tail -n +4 | xargs -r -I{} docker rmi "$repo:{}" >/dev/null 2>&1 || true; done'
}

ensure_admin_key() {
  ADMIN_KEY="$(grep -E '^CONVEX_SELF_HOSTED_ADMIN_KEY=' "$STATE" 2>/dev/null | cut -d= -f2- || true)"
  if [ -z "$ADMIN_KEY" ]; then
    log "generating the Convex admin key..."
    ADMIN_KEY="$(remote_compose exec -T convex-backend ./generate_admin_key.sh | tail -1 | tr -d '\r')"
    [ -n "$ADMIN_KEY" ] || die "could not generate the Convex admin key."
  fi
  ( umask 077
    printf '# Generated by scripts/deploy-prod.sh. Do not commit.\nCONVEX_SELF_HOSTED_URL=http://127.0.0.1:%s\nCONVEX_SELF_HOSTED_ADMIN_KEY=%s\n' \
      "$TUNNEL_PORT" "$ADMIN_KEY" > "$STATE" )
}

TUNNEL_SOCKET=""
open_tunnel() {
  TUNNEL_SOCKET="$(mktemp -u)"
  ssh "${SSH_OPTS[@]}" -f -N -M -S "$TUNNEL_SOCKET" -L "$TUNNEL_PORT:127.0.0.1:3210" "$@" "$DEPLOY_HOST"
}
close_tunnel() {
  [ -n "$TUNNEL_SOCKET" ] && ssh -S "$TUNNEL_SOCKET" -O exit "$DEPLOY_HOST" >/dev/null 2>&1 || true
  TUNNEL_SOCKET=""
}

# Holds secrets for the length of deploy_convex; removed however the script ends.
ENV_SEED=""
cleanup() {
  [ -z "$ENV_SEED" ] || rm -f "$ENV_SEED" "$ENV_SEED.bak"
  close_tunnel
}
trap cleanup EXIT

convex() { bunx convex "$@" --env-file "$STATE"; }

# Waits up to a minute. The pages work without the new data, only slower, so a
# migration that fails or takes longer doesn't stop the deploy.
watch_migrations() {
  local result
  for _ in $(seq 1 12); do
    sleep 5
    result=0
    convex run migrations:status | bun scripts/migrations-status.mjs || result=$?
    case "$result" in
      0) log "the data migrations are done."; return ;;
      2) log "WARNING: a data migration failed, and those after it are waiting. Fix the cause above, then: scripts/deploy-prod.sh run migrations:runAll"; return ;;
      3) ;;
      *) log "WARNING: could not read how far the data migrations are. Try: scripts/deploy-prod.sh run migrations:status"; return ;;
    esac
  done
  log "the data migrations are still running. See how far they are with: scripts/deploy-prod.sh run migrations:status"
}

deploy_convex() {
  [ -d node_modules ] || bun install --frozen-lockfile
  ensure_admin_key
  open_tunnel

  local seed
  seed="$(mktemp)"
  ENV_SEED="$seed"
  grep -E '^(POLAR_|CLERK_|MUX_|S3_|CHUNKIFY_|COCONUT_|VIDEO_PROCESSOR=|REVIEW_MEDIA_SIGNING_KEY=|AUTUMN_|DESKTOP_|RESEND_|EMAIL_|LIFECYCLE_|ADMIN_)' "$CONFIG" | grep -vE '^[A-Z_]+=$' > "$seed" || true
  sed -i.bak '/^CLERK_JWT_ISSUER_DOMAIN=/d' "$seed" && rm -f "$seed.bak"
  echo "CLERK_JWT_ISSUER_DOMAIN=$(clerk_issuer)" >> "$seed"
  echo "APP_ORIGIN=https://$APP_DOMAIN" >> "$seed"
  log "setting $(grep -c '=' "$seed" | tr -d ' ') Convex environment variable(s)..."
  convex env set --force --from-file "$seed" >/dev/null \
    || die "could not set the Convex environment variables."
  rm -f "$seed"

  log "deploying Convex functions..."
  convex deploy --yes
  log "running data migrations..."
  convex run migrations:runAll >/dev/null \
    || die "the data migrations did not start. Run them with: scripts/deploy-prod.sh run migrations:runAll"
  watch_migrations
  close_tunnel
}

summary() {
  cat <<EOF

  cutroom deployed to $DEPLOY_HOST
    App      https://$APP_DOMAIN
    API      https://$APP_DOMAIN/api
    Webhooks https://$APP_DOMAIN/http/polar/events, /http/webhooks/mux
    MCP      https://$APP_DOMAIN/mcp  (API keys: Settings > API keys)

  DNS: an A record for $APP_DOMAIN must point to the server.
  HTTPS certificates are issued on the first request after DNS resolves.
EOF
}

case "${1:-deploy}" in
  deploy)
    check_code
    wait_for_server
    build_and_push_web
    build_and_push_mcp
    upload_stack "$WEB_IMAGE" "$MCP_IMAGE"
    # Functions first: they keep working with the pages already open, while new
    # pages would call functions that don't exist yet.
    start_backend
    deploy_convex
    start_stack
    summary
    ;;
  web)
    check_code
    build_and_push_web
    # Keep the MCP server image the stack already runs (build it on the first deploy that needs it).
    MCP_IMAGE="$(remote_env MCP_IMAGE)"
    [ -n "$MCP_IMAGE" ] || build_and_push_mcp
    upload_stack "$WEB_IMAGE" "$MCP_IMAGE"
    start_stack
    ;;
  mcp)
    check_code
    build_and_push_mcp
    WEB_IMAGE="$(remote_env WEB_IMAGE)"
    [ -n "$WEB_IMAGE" ] || die "the web app isn't deployed yet. Run: scripts/deploy-prod.sh"
    upload_stack "$WEB_IMAGE" "$MCP_IMAGE"
    start_stack
    ;;
  convex)
    check_code
    deploy_convex
    ;;
  dashboard)
    ensure_admin_key
    remote_compose --profile dashboard up -d convex-dashboard >/dev/null
    log "Convex dashboard: http://127.0.0.1:6791 (admin key in $STATE). Ctrl-C to close."
    ssh "${SSH_OPTS[@]}" -N -L 6791:127.0.0.1:6791 -L 3210:127.0.0.1:3210 "$DEPLOY_HOST"
    ;;
  teams)
    ensure_admin_key
    open_tunnel
    convex run billing:listTeamsBilling
    close_tunnel
    ;;
  funnel)
    ensure_admin_key
    open_tunnel
    convex run activation:funnelForOperators
    close_tunnel
    ;;
  comp)
    [ $# -ge 3 ] || die "usage: deploy-prod.sh comp <team-slug> <basic|pro|studio|none> [note] [until, e.g. 2026-12-14T12:00:00Z]"
    case "$3" in basic|pro|studio) plan="$3" ;; none) plan="" ;; *) die "plan must be basic, pro, studio or none" ;; esac
    until_ms=""
    if [ -n "${5:-}" ]; then
      until_ms="$(date -u -d "$5" +%s 2>/dev/null)000" || die "could not read the date '$5'"
    fi
    comp_args="$(TEAM="$2" PLAN="$plan" NOTE="${4:-}" UNTIL="$until_ms" bun -e '
      const { TEAM, PLAN, NOTE, UNTIL } = process.env;
      console.log(JSON.stringify({
        teamSlug: TEAM,
        plan: PLAN || null,
        note: NOTE,
        ...(UNTIL ? { until: Number(UNTIL) } : {}),
      }));')"
    ensure_admin_key
    open_tunnel
    convex run billing:setTeamCompPlan "$comp_args"
    close_tunnel
    ;;
  run)
    [ $# -ge 2 ] || die "usage: deploy-prod.sh run <module:function> [json-args]"
    ensure_admin_key
    open_tunnel
    run_args="${3:-}"
    [ -n "$run_args" ] || run_args='{}'
    convex run "$2" "$run_args"
    close_tunnel
    ;;
  cli)
    [ $# -ge 2 ] || die "usage: deploy-prod.sh cli <convex args...>  (e.g. env list)"
    ensure_admin_key
    open_tunnel
    convex "${@:2}"
    close_tunnel
    ;;
  logs) remote_compose logs -f --tail 100 ;;
  ssh) ssh "${SSH_OPTS[@]}" "$DEPLOY_HOST" ;;
  *) die "unknown command '$1' (use: deploy, web, mcp, convex, dashboard, teams, funnel, comp, run, cli, logs, ssh)" ;;
esac
