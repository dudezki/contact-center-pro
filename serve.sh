#!/usr/bin/env sh
# Runs the local copy in one command.
#   ./serve.sh          latest main (fetched from origin) in .claude/worktrees/main-local, so this checkout's
#                        branch and uncommitted changes are left alone
#   ./serve.sh --here   this checkout as it is (its current branch)
# Either way it wraps `npm run local` (docs/18-run-locally.md): PostgreSQL in Docker, .env, new migrations, the demo
# seed (once), the web build, then the server on http://127.0.0.1:4173. Stop with Ctrl+C. The database keeps running
# in Docker; `npm run local:reset` deletes it and its data.
set -eu
root=$(cd "$(dirname "$0")" && pwd)
cd "$root"

fail() { printf 'serve.sh: %s\n' "$1" >&2; exit 1; }

command -v node >/dev/null 2>&1 || fail 'Node.js 24+ is required (https://nodejs.org).'
major=$(node -p 'process.versions.node.split(".")[0]')
[ "$major" -ge 24 ] || fail "Node.js 24+ is required; found $(node -v)."
command -v docker >/dev/null 2>&1 || fail 'Docker is required for the local database.'
docker info >/dev/null 2>&1 || fail 'Docker is not running. Start Docker Desktop and try again.'

# macOS writes ._* metadata files on external volumes. Inside .git they make git print "non-monotonic index";
# elsewhere they are ignored but would end up in dist/. All are safe to delete.
find . -name node_modules -prune -o -name '._*' -type f -exec rm -f {} + 2>/dev/null || true

case "${1:-}" in
  --here) app=$root ;;
  '')
    app=$root/.claude/worktrees/main-local
    echo 'Fetching the latest main...'
    git fetch --quiet origin main || fail 'Could not fetch origin/main (offline?). Use ./serve.sh --here to run this checkout.'
    if [ -e "$app/.git" ]; then
      git -C "$app" checkout --quiet --detach --force origin/main
      git -C "$app" clean --quiet -fd   # this worktree is only for running main; nothing is edited there
    else
      git worktree add --quiet --detach "$app" origin/main
    fi
    echo "Running main at $(git -C "$app" log -1 --format='%h %s')"
    # Share this checkout's database container, .env (runtime login password, secrets) and demo sign-ins. Links,
    # not copies, so a reseed or a new .env key lands in one place for both ./serve.sh and ./serve.sh --here.
    # Compose names the project after the checkout's folder; use the same name from inside the worktree.
    COMPOSE_PROJECT_NAME=$(basename "$root" | tr 'A-Z' 'a-z' | tr -cd 'a-z0-9_-')
    export COMPOSE_PROJECT_NAME
    touch .env && mkdir -p .local
    rm -rf "$app/.env" "$app/.local"
    ln -s "$root/.env" "$app/.env"
    ln -s "$root/.local" "$app/.local"
    ;;
  *) fail "Unknown option: $1 (use --here to run this checkout, or nothing for latest main)" ;;
esac
cd "$app"

port=$(sed -n 's/^PORT=//p' .env 2>/dev/null | tail -n 1)
port=${port:-4173}
if lsof -iTCP:"$port" -sTCP:LISTEN -n -P >/dev/null 2>&1; then
  fail "Port $port is already in use (is the app already running?). Stop that process first."
fi

# Install dependencies when they are missing or package-lock.json changed since the last install.
if [ ! -d node_modules ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  echo 'Installing dependencies...'
  npm ci
fi

# Start the database and wait for its health check: on a first run (or after `npm run local:reset`) PostgreSQL
# initialises its data directory first, which can outlast local-setup's own wait.
echo 'Starting the database...'
docker compose up -d --wait db >/dev/null || fail 'The database container did not become healthy (docker compose logs db).'

echo "Starting on http://127.0.0.1:$port (demo sign-ins: $app/.local/demo-accounts.json)"
exec npm run local
