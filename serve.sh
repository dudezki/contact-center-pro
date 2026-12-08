#!/usr/bin/env sh
# Runs the local copy in one command, with a live dashboard in the terminal.
#   ./serve.sh          latest main (fetched from origin) in .claude/worktrees/main-local, so this checkout's
#                       branch and uncommitted changes are left alone
#   ./serve.sh --here   this checkout as it is (its current branch)
# It does what `npm run local` does (docs/18-run-locally.md): PostgreSQL in Docker, .env, new migrations, the demo
# seed (once), the web build, then the server on http://127.0.0.1:4173. In a terminal it then shows a dashboard
# (status, health, database, errors) with keys: o open, r restart, l logs, q quit. Without a terminal (piped, CI) it
# prints the same steps as plain lines and keeps the server in the foreground. Step and server output go to
# .local/serve/. The database keeps running in Docker after you quit; `npm run local:reset` deletes it and its data.
set -u
root=$(cd "$(dirname "$0")" && pwd)
cd "$root"

mode=main
case "${1:-}" in
  '') ;;
  --here) mode=here ;;
  -h|--help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) printf 'serve.sh: unknown option: %s (try --help)\n' "$1" >&2; exit 2 ;;
esac

# ---------------------------------------------------------------------------------------------------------------
# Look. Colour and redraws only on a real terminal; NO_COLOR (https://no-color.org) turns colour off.
# ---------------------------------------------------------------------------------------------------------------
tty=0; [ -t 1 ] && [ "${TERM:-dumb}" != dumb ] && tty=1
live=0; [ "$tty" = 1 ] && [ -t 0 ] && live=1
if [ "$tty" = 1 ] && [ -z "${NO_COLOR:-}" ]; then
  e=$(printf '\033')
  B="$e[1m"; D="$e[2m"; R="$e[0m"; G="$e[32m"; Y="$e[33m"; X="$e[31m"; A="$e[38;5;209m"
else
  B=; D=; R=; G=; Y=; X=; A=
fi
K=; C=; [ "$tty" = 1 ] && { K=$(printf '\033[K'); C=$(printf '\r'); }   # clear to end of line; back to column 0

logs=$root/.local/serve
mkdir -p "$logs"
chmod 700 "$root/.local" 2>/dev/null
srvlog=$logs/server.log

now() { date +%s; }
dur() { s=$1; if [ "$s" -ge 3600 ]; then printf '%dh %02dm' $((s / 3600)) $((s % 3600 / 60));
  elif [ "$s" -ge 60 ]; then printf '%dm %02ds' $((s / 60)) $((s % 60)); else printf '%ds' "$s"; fi; }
rule() { printf '%*s' "$1" '' | sed 's/ /─/g'; }
fit() { printf '%s' "$1" | cut -c1-"$2"; }

header() {
  printf '\n  %s▍%s %sContact Center Pro%s  %slocal server · %s%s\n\n' "$A" "$R" "$B" "$R" "$D" "$1" "$R"
}

# A step: spinner while it runs (on a terminal), then ✓ with its time and an optional note, or ✗ with the end of
# its log. $1 label, $2 a function that prints the note afterwards (or -), then the command.
step() {
  label=$1; notefn=$2; shift 2
  slug=$(printf '%s' "$label" | tr 'A-Z ' 'a-z-')
  log=$logs/$slug.log
  : >"$log"
  t0=$(now)
  if [ "$tty" = 1 ]; then
    printf '\033[?25l'
    "$@" >>"$log" 2>&1 &
    pid=$!
    i=0
    while kill -0 "$pid" 2>/dev/null; do
      case $((i % 10)) in 0) f=⠋;; 1) f=⠙;; 2) f=⠹;; 3) f=⠸;; 4) f=⠼;; 5) f=⠴;; 6) f=⠦;; 7) f=⠧;; 8) f=⠇;; *) f=⠏;; esac
      printf '\r  %s%s%s %-14s %s%s%s%s' "$A" "$f" "$R" "$label" "$D" "$(dur $(($(now) - t0)))" "$R" "$K"
      i=$((i + 1)); sleep 0.1
    done
    wait "$pid"; rc=$?
    printf '\033[?25h'
  else
    "$@" >>"$log" 2>&1; rc=$?
  fi
  took=$(dur $(($(now) - t0)))
  if [ "$rc" -eq 0 ]; then
    note=; [ "$notefn" != - ] && note=$($notefn)
    printf '%s  %s✓%s %-14s %s%-7s%s %s%s\n' "$C" "$G" "$R" "$label" "$D" "$took" "$R" "$note" "$K"
    return 0
  fi
  printf '%s  %s✗%s %-14s %s%s%s %sfailed%s%s\n\n' "$C" "$X" "$R" "$label" "$D" "$took" "$R" "$X" "$R" "$K"
  tail -n 15 "$log" | sed "s/^/    $D/; s/\$/$R/"
  printf '\n  %sFull output: %s%s\n\n' "$D" "$log" "$R"
  exit 1
}
skip() { printf '  %s✓%s %-14s %s%-7s%s %s\n' "$G" "$R" "$1" "$D" '' "$R" "$2"; }
stop() { printf '  %s✗%s %s\n\n' "$X" "$R" "$1" >&2; exit 1; }

# ---------------------------------------------------------------------------------------------------------------
# Steps
# ---------------------------------------------------------------------------------------------------------------
header "$( [ "$mode" = main ] && echo 'latest main' || echo 'this checkout')"

checks() {
  command -v node >/dev/null 2>&1 || { echo 'Node.js 24+ is required (https://nodejs.org).'; return 1; }
  [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 24 ] || { echo "Node.js 24+ is required; found $(node -v)."; return 1; }
  command -v docker >/dev/null 2>&1 || { echo 'Docker is required for the local database.'; return 1; }
  docker info >/dev/null 2>&1 || { echo 'Docker is not running. Start Docker Desktop and try again.'; return 1; }
  # macOS writes ._* metadata files on external volumes. Inside .git they make git print "non-monotonic index";
  # elsewhere they are ignored but would end up in dist/. All are safe to delete.
  find . -name node_modules -prune -o -name '._*' -type f -exec rm -f {} + 2>/dev/null || true
}
checks_note() { printf 'node %s · docker %s' "$(node -v | tr -d v)" "$(docker version --format '{{.Server.Version}}' 2>/dev/null)"; }
step Checks checks_note checks

app=$root
code_note() {
  if [ "$mode" = main ]; then where=main; else
    where=$(git -C "$app" rev-parse --abbrev-ref HEAD 2>/dev/null)
    [ -n "$(git -C "$app" status --porcelain --untracked-files=no 2>/dev/null)" ] && where="$where*"
  fi
  printf '%s · %s' "$where" "$(git -C "$app" log -1 --format='%h %s' 2>/dev/null)"
}
if [ "$mode" = main ]; then
  app=$root/.claude/worktrees/main-local
  code() {
    git fetch --quiet origin main || { echo 'Could not fetch origin/main (offline?). Use ./serve.sh --here to run this checkout.'; return 1; }
    if [ -e "$app/.git" ]; then
      git -C "$app" checkout --quiet --detach --force origin/main &&
      git -C "$app" clean --quiet -fd   # this worktree is only for running main; nothing is edited there
    else
      git worktree add --quiet --detach "$app" origin/main
    fi
  }
  step Code code_note code
  # Share this checkout's database container, .env (runtime login password, secrets) and demo sign-ins. Links,
  # not copies, so a reseed or a new .env key lands in one place for both ./serve.sh and ./serve.sh --here.
  # Compose names the project after the checkout's folder; use the same name from inside the worktree.
  COMPOSE_PROJECT_NAME=$(basename "$root" | tr 'A-Z' 'a-z' | tr -cd 'a-z0-9_-')
  export COMPOSE_PROJECT_NAME
  touch .env
  rm -rf "$app/.env" "$app/.local"
  ln -s "$root/.env" "$app/.env"
  ln -s "$root/.local" "$app/.local"
fi
[ "$mode" = here ] && skip Code "$(code_note)"
cd "$app"

port=$(sed -n 's/^PORT=//p' .env 2>/dev/null | tail -n 1); port=${port:-4173}
host=$(sed -n 's/^HOST=//p' .env 2>/dev/null | tail -n 1); host=${host:-127.0.0.1}
url=http://$host:$port
lsof -iTCP:"$port" -sTCP:LISTEN -n -P >/dev/null 2>&1 &&
  stop "Port $port is already in use (is the app already running?). Stop that process first."

# Install dependencies when they are missing or package-lock.json's content changed since the last install (by
# checksum: a checkout can touch the file's date without changing it).
lock=$(cksum <package-lock.json)
if [ ! -d node_modules ] || [ "$(cat node_modules/.serve-lock 2>/dev/null)" != "$lock" ]; then
  deps() { npm ci && printf '%s\n' "$lock" >node_modules/.serve-lock; }
  deps_note() { printf '%s packages' "$(ls node_modules | wc -l | tr -d ' ')"; }
  step Dependencies deps_note deps
else
  skip Dependencies 'up to date'
fi

# Wait for the database's health check: on a first run (or after `npm run local:reset`) PostgreSQL initialises its
# data directory first, which can outlast local-setup's own wait.
db_note() { printf 'postgres 16 · 127.0.0.1:55432'; }
step Database db_note docker compose up -d --wait db
dbid=$(docker compose ps -q db 2>/dev/null)

setup_note() {
  n=$(grep -c '^applied ' "$logs/setup.log"); s=; [ "$n" -ne 1 ] && s=s
  if grep -q 'Seeded the demo' "$logs/setup.log"; then seed='demo seeded'; else seed='demo data kept'; fi
  printf '%s new migration%s · %s' "$n" "$s" "$seed"
}
step Setup setup_note node scripts/local-setup.ts

build_note() { printf 'dist/ · %s' "$(du -sh dist 2>/dev/null | cut -f1 | tr -d ' ')"; }
step Build build_note npm run build

# The server runs as a direct child (not through npm) so its pid is the node process: quit and restart signal it
# directly, and the dashboard reads its memory.
spid=
start_server() {
  printf '\n--- start %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" >>"$srvlog"
  node --env-file-if-exists=.env server/index.ts >>"$srvlog" 2>&1 &
  spid=$!
  started=$(now)
  mark=$(wc -l <"$srvlog")
}
healthy() { [ "$(curl -s -o /dev/null -m 2 -w '%{http_code}' "$url/api/config")" = 200 ]; }
wait_healthy() {
  i=0
  while [ $i -lt 120 ]; do
    healthy && return 0
    kill -0 "$spid" 2>/dev/null || { echo 'The server exited while starting:'; tail -n 15 "$srvlog"; return 1; }
    sleep 0.5; i=$((i + 1))
  done
  echo "No answer from $url/api/config after 60s."; return 1
}
stop_server() { [ -n "$spid" ] && kill "$spid" 2>/dev/null && wait "$spid" 2>/dev/null; spid=; }

cleanup_done=0
cleanup() {
  [ "$cleanup_done" = 1 ] && return; cleanup_done=1
  [ -n "${saved_tty:-}" ] && stty "$saved_tty" 2>/dev/null
  [ "$live" = 1 ] && printf '\033[?25h\033[?1049l'
  if [ -n "$spid" ]; then
    stop_server
    printf '\n  %s■%s Server stopped. %sThe database keeps running in Docker; npm run local:reset removes it.%s\n\n' \
      "$Y" "$R" "$D" "$R"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

start_server
server_note() { printf '%s' "$url"; }
step Server server_note wait_healthy

# ---------------------------------------------------------------------------------------------------------------
# Dashboard
# ---------------------------------------------------------------------------------------------------------------
setting() { sed -n "s/^$1=//p" .env 2>/dev/null | tail -n 1; }
has() { grep -qE "^$1=.+" .env 2>/dev/null; }
onoff() { [ "$(setting "$1")" = 1 ] && printf on || printf off; }
services() {
  list=
  for pair in ANTHROPIC_API_KEY:Claude OLLAMA_BASE_URL:Ollama ABLY_API_KEY:Ably LIVEKIT_API_KEY:LiveKit \
              GMAIL_USER:Gmail SMTP_HOST:SMTP RESEND_API_KEY:Resend; do
    has "${pair%%:*}" && list="$list${list:+, }${pair#*:}"
  done
  printf '%s' "${list:-none set in .env}"
}
accounts() { grep -c '"user"' .local/demo-accounts.json 2>/dev/null || echo 0; }
summary_lines() {
  printf '  %s%-10s%s %s\n' "$D" Code "$R" "$(code_note)"
  printf '  %s%-10s%s %s sign-ins in .local/demo-accounts.json %s(the sign-in picker fills the password)%s\n' \
    "$D" Demo "$R" "$(accounts)" "$D" "$R"
  printf '  %s%-10s%s simulator %s · self-serve %s · public demo sign-in %s\n' "$D" Features "$R" \
    "$(onoff DEMO_SIMULATION)" "$(onoff SELF_SERVE)" "$(onoff DEMO_AUTH_PUBLIC)"
  printf '  %s%-10s%s %s\n' "$D" Services "$R" "$(services)"
}

if [ "$live" = 0 ]; then
  printf '\n'; summary_lines
  printf '\n  %s●%s Running at %s%s%s · server output in %s\n' "$G" "$R" "$B" "$url" "$R" "$srvlog"
  wait "$spid"; rc=$?; spid=
  printf '  %s✗%s The server exited (%s). Last lines:\n' "$X" "$R" "$rc"; tail -n 15 "$srvlog" | sed 's/^/    /'
  exit "$rc"
fi

static=$(summary_lines)
draw() {
  cols=$(stty size 2>/dev/null | cut -d' ' -f2)
  [ "${cols:-0}" -gt 20 ] 2>/dev/null || cols=80   # some terminals (and pseudo-terminals) report no size
  w=$((cols - 4)); [ "$w" -gt 96 ] && w=96
  if kill -0 "$spid" 2>/dev/null; then
    probe=$(curl -s -o /dev/null -m 2 -w '%{http_code} %{time_total}' "$url/api/config")
    code=${probe%% *}; ms=$(printf '%s' "${probe#* }" | awk '{printf "%d", $1 * 1000}')
    if [ "$code" = 200 ]; then state="$G● Running$R"; else state="$Y● Starting$R"; fi
    rss=$(ps -o rss= -p "$spid" 2>/dev/null | tr -d ' ')
    srv="pid $spid · $(( ${rss:-0} / 1024 )) MB · /api/config $code in $ms ms"
    up="up $(dur $(($(now) - started)))"
  else
    state="$X● Stopped$R"; srv="not running · press r to start it again"; up=
  fi
  dbh=$(docker inspect -f '{{.State.Health.Status}}' "$dbid" 2>/dev/null || echo 'not found')
  case $dbh in healthy) dbc=$G;; starting) dbc=$Y;; *) dbc=$X;; esac
  errs=$(tail -n +"$((mark + 1))" "$srvlog" | grep -v '^Dashboard listening' | grep -c .)

  {
    header "$( [ "$mode" = main ] && echo 'latest main' || echo 'this checkout')"
    printf '  %s   %s%s%s   %s%s%s\n\n' "$state" "$B" "$url" "$R" "$D" "$up" "$R"
    printf '  %s%-10s%s %s\n' "$D" Server "$R" "$srv"
    printf '  %s%-10s%s %s%s%s · 127.0.0.1:55432 · postgres 16\n' "$D" Database "$R" "$dbc" "$dbh" "$R"
    printf '%s\n' "$static"
    printf '\n'
    if [ "$errs" -eq 0 ]; then
      printf '  %s%-10s%s %snone since start%s\n' "$D" Errors "$R" "$G" "$R"
    else
      printf '  %s%-10s%s %s%s since start%s %s(latest below; l opens the full log)%s\n' "$D" Errors "$R" "$X" "$errs" "$R" "$D" "$R"
      tail -n +"$((mark + 1))" "$srvlog" | grep -v '^Dashboard listening' | grep . | tail -n 5 | while IFS= read -r line; do
        printf '  %s           %s%s\n' "$D" "$(fit "$line" $((w - 11)))" "$R"
      done
    fi
    printf '\n  %s%s%s\n' "$D" "$(rule "$w")" "$R"
    printf '  %so%s open   %sr%s restart   %sl%s logs   %sq%s quit\n' "$B" "$R" "$B" "$R" "$B" "$R" "$B" "$R"
  } | sed "s/\$/$K/"
}

saved_tty=$(stty -g)
stty -icanon -echo min 0 time 10   # a key read returns after 1s with nothing: that is the refresh tick
printf '\033[?1049h\033[?25l'
while :; do
  printf '\033[H'; draw; printf '\033[J'
  key=$(dd bs=1 count=1 2>/dev/null)
  case $key in
    q|Q) break ;;
    o|O) (open "$url" || xdg-open "$url") >/dev/null 2>&1 & ;;
    r|R) stop_server; start_server ;;
    l|L) stty "$saved_tty"; printf '\033[?1049l'; less +G "$srvlog"
         stty -icanon -echo min 0 time 10; printf '\033[?1049h\033[?25l' ;;
  esac
done
exit 0
