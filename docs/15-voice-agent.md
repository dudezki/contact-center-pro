# Voice agent (LiveKit)

Real calls to a campaign's AI agent. The agent speaks as the campaign's **Setup** tab describes it: the script, AI persona, guardrails, hand-off rule and ideal customer profile. There are two ways to reach it:

1. **Test call** on the campaign Setup tab (AI persona section). The campaign's manager, or an admin, talks to the agent from the browser microphone and sees a live transcript. No phone number is needed.
2. **A phone call** to a number that belongs to an inbound campaign with AI or blended agents.

Both show on the Call dashboard as a live AI call. A manager who barges in sees the real transcript.

## How it fits together

```
Browser (web/TestCall.vue) ── WebRTC ──► LiveKit Cloud room ◄── SIP ── Phone caller
        │ POST …/campaigns/:id/test-call                      │ dispatch (token or SIP rule)
        ▼                                                     ▼
App API on Vercel (server/voice.ts) ◄── HTTPS, signed ── Voice agent worker (agent/, hosted by LiveKit Cloud)
        │ RLS, tenant role                                     │ STT → LLM → TTS via LiveKit Inference
        ▼
Postgres: voice_sessions, voice_transcript_lines, calls (voice = true)
```

- **The worker** (`agent/`) is a Node/TypeScript LiveKit Agents app (`@livekit/agents` 1.10). Vercel functions cannot hold a call open, so it runs on LiveKit Cloud's agent hosting. It has no database access and stores no workspace data or credentials.
- **When a call starts**, the worker calls `POST /api/voice/worker/sessions`. The app works out the workspace and campaign, creates the session and the call row, and returns the agent's instructions, greeting and models. Editing the Setup tab changes the agent from the next call.
- **During the call**, the worker posts each finished turn (caller or agent) and finally the end of the call to `POST /api/voice/worker/sessions/:id/events`.
- **Speech and model** run through LiveKit Inference by default, so no separate speech or model keys are needed. Each stage is a setting in the app's environment: `VOICE_STT_MODEL` (default `deepgram/nova-3`), `VOICE_LLM_MODEL` (`openai/gpt-4.1-mini`), `VOICE_TTS_MODEL` (`cartesia/sonic-3`) and `VOICE_TTS_VOICE`. Switching vendors is a setting, not a code change. The persona's language selects the speech recognition language (`multi` when it is not one of the common ones).

## Security and isolation

- **Starting a test call** needs `campaign_manage` and the same ownership check as editing the campaign (its manager or an admin). Each start is audited as `voice.test_call`. A person can have at most two open test calls. A test the agent never joined expires after ten minutes.
- **The browser** gets a LiveKit token for one room (`cc-test-<uuid>`), valid for 15 minutes, with no admin rights. The token's room configuration dispatches the agent named `VOICE_AGENT_NAME` (default `cc-voice-agent`) and carries a **start token**.
- **Worker requests** all need `Authorization: Bearer <VOICE_AGENT_SECRET>`. On top of that:
  - A **start token** (HMAC-SHA256, 10 minutes, single use) names one workspace and one session, and must match the room.
  - A **phone call** has no start token. The number that was dialed names the campaign. A number synced and assigned in the telephony setup (`dashboard.telephony_number_target`, once that is installed) is used first. Otherwise the app uses the number typed on an inbound AI or blended campaign (`dashboard.voice_campaign_for_number`, digits compared). Both answer only for a single match. An unknown or ambiguous number is refused, and the agent leaves the call without speaking.
  - Every later request carries a **session token** (2 hours) that names one workspace and one session. A start token cannot post events, and a session token cannot start a call.
- **All writes** run under the tenant role for the workspace the token names, so row-level security keeps them in that workspace. Caller numbers are stored masked. A transcript holds at most 500 lines of 2,000 characters.
- **The demo simulator** leaves voice calls (`calls.voice`) alone, so they end only when the call really ends.

## LiveKit credentials

The app mints room tokens with the workspace's own LiveKit connection when the telephony setup provides one (`useWorkspaceLiveKit` in `server/voice.ts`). Otherwise it uses the platform's LiveKit project from `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET`. The worker answers only in the LiveKit project it is deployed to, so a workspace that brings its own LiveKit project also deploys the worker there.

The browser connects to `*.livekit.cloud`. For a self-hosted LiveKit server, add its origins to `LIVEKIT_CSP_ORIGINS` (space-separated `wss://` and `https://` origins) so the Content Security Policy allows them.

## Shared agent option (current deployment)

This deployment reuses the LiveKit project of the CONNECT. demo (dudezki/contact-center-demo). That plan allows only one hosted agent, so its Python agent `connect-agent` gets a contact center mode (`backend/agent/contact_center.py` there) that speaks the same worker API as `agent/` here. To use it:
- On Vercel, set `VOICE_AGENT_NAME=connect-agent` and that project's `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET`.
- On the agent, set `CC_API_URL` and `VOICE_AGENT_SECRET` (`lk agent update-secrets`), then run `lk agent deploy` from `backend/` there.
- Skip step 3 below: `agent/` here is for a dedicated LiveKit project.

## Setup

1. **LiveKit project.** Create a project at [cloud.livekit.io](https://cloud.livekit.io). Copy its URL (`wss://….livekit.cloud`), API key and API secret.
2. **App environment (Vercel).** Set `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` (or connect LiveKit per workspace in Settings → Integrations), and set `VOICE_AGENT_SECRET` to a random value of 32 or more characters, for example `openssl rand -base64 36`. Redeploy.
3. **Deploy the worker.** Install the [LiveKit CLI](https://docs.livekit.io/home/cli/) and run `lk cloud auth`. Then, from `agent/`:
   ```sh
   lk agent create --secrets CC_API_URL=https://contact-center-pro.vercel.app --secrets VOICE_AGENT_SECRET=<same value as on Vercel>
   ```
   The CLI asks for a region (or pass `--region us-east`) and builds the image from `agent/Dockerfile`. Later changes deploy with `lk agent deploy`, and secrets change with `lk agent update-secrets --secrets KEY=VALUE`. LiveKit Cloud provides `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` to the worker itself. For a local run, copy `agent/.env.example` to `agent/.env`, then run `npm ci && npm run build && node --env-file=.env dist/main.js dev`.
4. **Test from the browser.** Open an inbound campaign with AI or blended agents, go to **Setup**, save the setup, and press **Start test call**. Allow the microphone.
5. **Phone calls (optional).**
   - Buy a number in LiveKit Cloud (Telephony → Phone numbers), or bring a SIP trunk from Twilio, Telnyx and others.
   - Add a dispatch rule that sends calls on that number to the agent named `cc-voice-agent` (individual rooms).
   - Put the same number on the inbound campaign, or sync it and assign it to the campaign in the telephony setup.

## Limits and next steps

- The agent cannot transfer to a human yet. When the hand-off rule applies, it says a team member will follow up and ends politely.
- Calls are not recorded. Only the text transcript is stored.
- The worker reads only the campaign Setup. AI Layer agents and their tools are not available on calls yet.
- Per-campaign model choice and BYOK speech keys (LiveKit plugins for OpenAI, Deepgram, ElevenLabs) are possible next steps.
