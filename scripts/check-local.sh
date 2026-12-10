#!/usr/bin/env bash
set -euo pipefail
umask 077
root="$(mktemp -d /tmp/contact-center-check.XXXXXX)"
export PGHOST="$root" PGPORT=55473
# CHECK_PORT runs the check beside a local copy already on 4173 (npm run local).
export PORT="${CHECK_PORT:-4173}"
export CHECK_URL="http://127.0.0.1:$PORT"
app=''
mock=''
demo_app=''
cleanup() {
  if [[ -n "$mock" ]]; then kill "$mock" 2>/dev/null || true; fi
  if [[ -n "$demo_app" ]]; then kill "$demo_app" 2>/dev/null || true; wait "$demo_app" 2>/dev/null || true; fi
  if [[ -n "$app" ]]; then
    kill "$app" 2>/dev/null || true
    wait "$app" 2>/dev/null || true
  fi
  pg_ctl -D "$root/db" stop -m fast >/dev/null 2>&1 || true
  if [[ "${CHECK_KEEP_LOGS:-}" == 1 ]]; then printf 'Check files: %s\n' "$root"; else rm -rf "$root"; fi
}
trap cleanup EXIT
initdb -D "$root/db" -A trust > "$root/init.log"
pg_ctl -D "$root/db" -l "$root/pg.log" -o "-h '' -p $PGPORT -k $root -c unix_socket_permissions=0700" start
createdb contact_center
for migration in db/migrations/*.sql; do psql -X -d contact_center -v ON_ERROR_STOP=1 -f "$migration"; done
psql -X -d contact_center -f scripts/create-runtime.sql
psql -X -d contact_center -f db/tests/tenant_isolation.sql
psql -X -d contact_center -f db/tests/integration_isolation.sql
psql -X -d contact_center -f db/tests/notification_isolation.sql
psql -X -d contact_center -f db/tests/telephony_isolation.sql
psql -X -d contact_center -f db/tests/dialer_isolation.sql
psql -X -d contact_center -f db/tests/clip_isolation.sql
psql -X -d contact_center -f db/tests/voice_isolation.sql
psql -X -d contact_center -f db/tests/runs_isolation.sql
psql -X -d contact_center -f db/tests/points_isolation.sql
psql -X -d contact_center -f db/tests/self_serve_isolation.sql
psql -X -d contact_center -f db/tests/industries_isolation.sql
psql -X -d contact_center -f db/tests/companies_isolation.sql
psql -X -d contact_center -f db/tests/icp_isolation.sql
psql -X -d contact_center -f db/tests/photos_isolation.sql
psql -X -d contact_center -f db/tests/demo_isolation.sql
psql -X -d contact_center -f db/tests/approvals_isolation.sql
psql -X -d contact_center -f db/tests/attendance_isolation.sql
psql -X -d contact_center -f db/tests/org_isolation.sql
PGDATABASE=contact_center node scripts/seed.ts > "$root/credentials.json"
export TEST_CREDENTIALS="$root/credentials.json"
# The assistant talks to a local stand-in for the Claude API, never the real one.
node tests/mock-anthropic.ts &
mock=$!
export MOCK_ANTHROPIC_URL=http://127.0.0.1:4181
# Live updates publish to the same stand-in's Ably endpoints (the browser check cannot reach Ably and keeps polling).
# Workspace providers (Settings, Integrations), Apollo enrichment and Vapi talk to the same stand-in: OpenAI and Google AI
# through their base URLs, Ollama through a loopback address, which ALLOW_PRIVATE_LLM_ENDPOINTS permits for this check only.
# OLLAMA_BASE_URL also sends every Ollama request there (including the assistants' native /api/chat backend), whatever
# address a test saves, so the check never calls a real Ollama server.
# Self-serve sign-up sends its verification and reset emails to the same stand-in's Resend endpoint (GET /email-log).
# The voice agent check acts as the worker (agent/) with a check-only secret and a placeholder LiveKit project.
export VOICE_AGENT_SECRET=check-only-voice-agent-secret-0123456789 LIVEKIT_URL=wss://check.livekit.cloud
PGUSER=dashboard_runtime PGDATABASE=contact_center DEMO_AUTH=1 LIVEKIT_API_KEY=APIcheck LIVEKIT_API_SECRET=check-only-livekit-secret-0123456789 ANTHROPIC_API_KEY=test-key ANTHROPIC_BASE_URL=$MOCK_ANTHROPIC_URL \
  OPENAI_BASE_URL=$MOCK_ANTHROPIC_URL/v1 GOOGLE_AI_BASE_URL=$MOCK_ANTHROPIC_URL/v1 OLLAMA_BASE_URL=$MOCK_ANTHROPIC_URL ALLOW_PRIVATE_LLM_ENDPOINTS=1 \
  APOLLO_BASE_URL=$MOCK_ANTHROPIC_URL VAPI_BASE_URL=$MOCK_ANTHROPIC_URL/vapi LIVEKIT_API_BASE_URL=$MOCK_ANTHROPIC_URL VAPI_SIP_HOST=sip.check.vapi VAPI_WEBHOOK_ORIGIN=https://check.example INTEGRATIONS_SECRET=check-only-integrations-secret \
  ABLY_API_KEY=appid.keyid:check-secret ABLY_REST_URL=$MOCK_ANTHROPIC_URL/ably \
  SELF_SERVE=1 RESEND_API_KEY=test-key RESEND_BASE_URL=$MOCK_ANTHROPIC_URL EMAIL_FROM='Lume <noreply@check.example>' node server/index.ts > "$root/app.log" 2>&1 &
app=$!
# A second server on the same database as the public demo site (DEMO_SITE_MODE=demo, tests/demo.test.ts): visitors
# request demo logins, which go to the same Resend stand-in, and the seeded accounts do not sign in.
export DEMO_CHECK_PORT=$((PORT + 20)) DEMO_CHECK_URL="http://127.0.0.1:$((PORT + 20))"
PORT=$DEMO_CHECK_PORT PGUSER=dashboard_runtime PGDATABASE=contact_center DEMO_AUTH=1 DEMO_SITE_MODE=demo INTEGRATIONS_SECRET=check-only-integrations-secret \
  RESEND_API_KEY=test-key RESEND_BASE_URL=$MOCK_ANTHROPIC_URL EMAIL_FROM='Lume <noreply@check.example>' node server/index.ts > "$root/demo.log" 2>&1 &
demo_app=$!
for (( attempt=0; attempt<70; attempt++ )); do
  if curl -fsS "$CHECK_URL/" >/dev/null 2>&1 && curl -fsS "$DEMO_CHECK_URL/" >/dev/null 2>&1; then break; fi
  if ! kill -0 "$app" 2>/dev/null; then cat "$root/app.log"; exit 1; fi
  if ! kill -0 "$demo_app" 2>/dev/null; then cat "$root/demo.log"; exit 1; fi
  sleep 0.1
done
if [[ "${CHECK_BROWSER:-}" == 1 ]]; then node scripts/browser-check.ts; fi
npm test || { cat "$root/app.log"; tail -20 "$root/demo.log"; exit 1; }
