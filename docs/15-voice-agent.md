# Voice agents (LiveKit)

Real calls to AI voice agents, inbound and outbound. Who speaks is an **assistant with a voice profile**; how the call is connected is the workspace's **voice backend** (LiveKit today).

- **Where things live.** Assistants holds the agents in one list: voice agents are ordinary rows with a call chip (the Gatekeeper's is tinted), and each agent's page has its *Voice* tab (profile), the simulator and the Gatekeeper switch. Settings → Integrations → Telephony holds what the agents use to reach calls: the services and their numbers. Each voice service's drawer (its row in the list) carries its own voice call settings: LiveKit's has "Use LiveKit for voice calls", the SIP outbound trunk and the bring-your-own-LiveKit worker setup; Vapi's has "Use Vapi for voice calls", the assistant setup steps, the default outbound number and the Vapi bridge (`web/VoiceSettings.vue`).
- **Inbound Agent (Gatekeeper).** The Northstar demo is seeded with one (`scripts/seed-ai-agents.ts`). *New Gatekeeper* at the top of the Assistants list creates it in one click (shown while there is none): an assistant with an inbound voice profile, set as the workspace's default inbound agent. Any agent with an inbound voice can be made the Gatekeeper instead from the Voice box on its page (Make Gatekeeper, which replaces the current one). It answers every inbound campaign that has not picked its own voice agent, and numbers routed to a queue rather than a campaign.
- **Outbound only inside campaigns.** An agent whose profile covers outbound is picked on an outbound campaign's Setup tab. There is no workspace-wide outbound agent and no voice dialing outside a campaign.
- **Campaign context.** On a campaign's calls the agent speaks from its own profile, and the campaign's Setup tab (goal, script, questions, objections, customer profile, guardrails, hand-off) is added as context. A campaign with no voice agent and no Gatekeeper falls back to its Setup persona, converted to the same standard profile.
- **Simulator.** An assistant's page (admins) has a *Voice* section with the profile editor and a shared right-side simulation drawer: **Type** (the agent's own model answers in character, no voice backend needed, counts toward the daily AI budget) or **Talk** (a browser voice call). The drawer identifies whether Talk uses LiveKit or Vapi and keeps Edit agent and Delete in its header. An agent that takes both directions can be simulated either way. Campaign Setup opens the same drawer for its selected agent or inbound Gatekeeper; Type and Talk both use the saved campaign context.
- **Test calls.** When no voice assistant is selected, a campaign's Setup tab keeps **Test call** (inbound) or **Test outbound call** in the browser for its campaign persona. The linked-agent simulator's Talk mode uses that existing campaign call path. For admins on outbound campaigns **Call my phone** rings a real phone through the workspace's SIP outbound trunk.

## The voice profile (`cc.voice-agent/v1`)

One provider-neutral JSON document per agent (`ai_layer_agents.voice_profile`, validated by `server/voice-profile.ts`). `voice_direction` is `inbound`, `outbound`, `both` or off.

| Field | Meaning |
| --- | --- |
| `identity.name`, `identity.role` | Who the agent says it is. |
| `language`, `tone` | Speech language (also picks the recognition language) and one of the campaign tones. |
| `disclosure` | Said first on every call, for example that the caller is speaking with an AI. |
| `inbound.greeting` | How it answers. |
| `outbound.opening`, `outbound.voicemail`, `outbound.voicemailMessage` | How it opens a call it placed, and whether it hangs up or leaves a message on voicemail. Outbound calls always honour "don't call me again". |
| `limits.maxCallMinutes` | 1 to 30. The worker says goodbye and leaves at the limit. |
| `models.stt`, `models.llm`, `models.tts`, `models.voice` | LiveKit Inference names. Blank uses the deployment's `VOICE_*` defaults. |

Behavior is configured once in the assistant's shared **Instructions** field (up to 40,000 characters), not repeated in the Talk profile or provider setup. `compileProfile` combines those instructions with the voice controls, direction and optional campaign into the worker's `{ name, instructions, greeting, speaksFirst, maxCallSeconds, direction, models }`. Every backend adapter receives the same compiled result, so changing provider does not change the agent's instructions.

## Backends (`server/voice-backends.ts`)

An adapter connects a person and the agent: a browser grant (room token with agent dispatch) and an outbound dial (`createSipParticipant` on the workspace's SIP outbound trunk, waiting for an answer, then an explicit agent dispatch). Inbound phone calls are routed by the provider itself (a LiveKit dispatch rule pointed at the worker). LiveKit and Vapi adapters are both implemented; Vapi is used through its SIP bridge and linked assistant. The worker API below does not change between backends.

## Bring your own LiveKit

A workspace can run calls in its own LiveKit Cloud project with its own copy of the worker (`agent/`). Settings → Integrations → Telephony guides an admin through it:

1. **Connect the project.** The LiveKit row in Telephony (URL, API key, secret). From then on, test calls, the simulator and Call my phone mint tokens and dispatch in that project. Without it, the platform's project and agent are used.
2. **Generate the worker credential.** 32 random bytes, shown once; only its SHA-256 and last four characters are stored (`voice_settings.worker_secret_hash`, migration 022). Generating again replaces it; *Revoke* removes it.
3. **Name the agent** (default `cc-voice-agent`). Dispatch in the workspace's project uses this name.
4. **Deploy.** The worker is published as an image, `ghcr.io/dudezki/contact-center-voice-agent:latest` (built from `agent/` by `.github/workflows/voice-agent-image.yml`; `:sha-<commit>` tags pin a version). The workspace needs no access to this repository: in an empty folder, a one-line `Dockerfile` (`FROM <image>`) and `lk agent create` with the secrets `CC_API_URL`, `CC_WORKSPACE_ID`, `VOICE_AGENT_SECRET` (the credential) and `VOICE_AGENT_NAME`. LiveKit Cloud builds from that Dockerfile; `lk agent deploy` in the same folder picks up a newer image. The page shows the exact commands. `VOICE_AGENT_IMAGE` on the app overrides the image it shows. The GHCR package must be public for tenants to pull it (GitHub → Packages → contact-center-voice-agent → Package settings → Change visibility).
5. **Verify.** The worker calls `POST /api/voice/worker/ping` when it starts and on every call; the page shows when it last checked in.

Isolation: a worker that sends `X-Voice-Workspace` must present that workspace's credential (checked against the stored hash through `dashboard.voice_worker_secret`, a definer function). It can only start sessions whose start token names that workspace, only answer numbers that belong to it, and only post events for its sessions. The platform's `VOICE_AGENT_SECRET` still signs all start and session tokens and is never given to a workspace.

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
- **When a call starts**, the worker calls `POST /api/voice/worker/sessions`. The app works out the workspace, campaign and agent (the session's own agent for a simulator test, else the campaign's voice agent, else the Gatekeeper for inbound, else the campaign's Setup persona), creates the session and the call row, and returns the compiled profile. Editing the profile or the Setup tab changes the agent from the next call. A simulator test of an agent alone has no queue, so it does not show on the Call dashboard.
- **During the call**, the worker posts each finished turn (caller or agent) and finally the end of the call to `POST /api/voice/worker/sessions/:id/events`.
- **Speech and model** run through LiveKit Inference by default, so no separate speech or model keys are needed. Each stage is a setting in the app's environment: `VOICE_STT_MODEL` (default `deepgram/nova-3`), `VOICE_LLM_MODEL` (`openai/gpt-4.1-mini`), `VOICE_TTS_MODEL` (`cartesia/sonic-3`) and `VOICE_TTS_VOICE`. Switching vendors is a setting, not a code change. The persona's language selects the speech recognition language (`multi` when it is not one of the common ones).

## Security and isolation

- **Starting a test call** needs `campaign_manage` and the same ownership check as editing the campaign (its manager or an admin). Each start is audited as `voice.test_call`. A person can have at most two open test calls. A test the agent never joined expires after ten minutes.
- **The simulator, voice profiles, voice settings, the Gatekeeper and worker credentials** are admin only (`ai_manage`), audited as `voice.agent_test`, `ai_agent.voice`, `voice.settings`, `ai_agent.create`, `voice.worker_secret` and `voice.worker_secret_revoke`. Profile saves carry a version, so two admins cannot overwrite each other. An agent cannot drop a direction while it is the Gatekeeper or a campaign uses it for that direction.
- **Call my phone** is for admins on outbound AI campaigns, needs a SIP outbound trunk ID in the voice settings, takes an E.164 number, refuses numbers marked do-not-call in the CRM, and allows ten a day per person. The number is stored masked. It is audited as `voice.phone_test`; a call that is not answered ends the session as `not_answered`.
- **The browser** gets a LiveKit token for one room (`cc-test-<uuid>`), valid for 15 minutes, with no admin rights. The token's room configuration dispatches the agent named `VOICE_AGENT_NAME` (default `cc-voice-agent`) and carries a **start token**.
- **Worker requests** all need `Authorization: Bearer <VOICE_AGENT_SECRET>`. On top of that:
  - A **start token** (HMAC-SHA256, 10 minutes, single use) names one workspace and one session, and must match the room.
  - A **phone call** has no start token. The number that was dialed names the campaign. A number synced and assigned in the telephony setup (`dashboard.telephony_number_target`, once that is installed) is used first. Otherwise the app uses the number typed on an inbound AI or blended campaign (`dashboard.voice_campaign_for_number`, digits compared). Both answer only for a single match. An unknown or ambiguous number is refused, and the agent leaves the call without speaking. The campaign's status decides whether it takes the call: only a **running** campaign does. A draft, paused or completed campaign's number is refused with `campaign_not_running` (the agent leaves without speaking; through Vapi's assistant-request the reply is an error, so Vapi ends the call). Test calls (browser, simulator, Call my phone) work in any status, so a draft can be tried before it starts.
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
4. **Test from the browser.** Open a campaign with AI or blended agents, go to **Setup**, save the setup, and press **Start test call**. Allow the microphone. Or press New Gatekeeper on the Assistants page and use the simulator on its own page.
5. **Phone calls (optional).**
   - Buy a number in LiveKit Cloud (Telephony → Phone numbers), or bring a SIP trunk from Twilio, Telnyx and others.
   - Add a dispatch rule that sends calls on that number to the agent named `cc-voice-agent` (individual rooms).
   - Put the same number on the inbound campaign, or sync it and assign it to the campaign (or a queue, for the Gatekeeper) in the telephony setup.
6. **Outbound phone tests (optional).** Create a SIP outbound trunk in LiveKit Cloud (Telephony → SIP trunks, with your carrier's credentials) and paste its ID (`ST_…`) into the LiveKit drawer under Settings → Integrations → Telephony (Voice calls, SIP outbound trunk).

## Limits and next steps

- The agent cannot transfer to a human yet. When the hand-off rule applies, it says a team member will follow up and ends politely.
- Calls are not recorded. Only the text transcript is stored.
- Voice agents have no tools yet: they cannot look anything up or change anything during a call. Voice-safe tools, testable in the simulator, are the next step.
- Live campaign dialing (the pacing dialer) is still simulated; only the outbound test calls above reach a real phone.
- Per-campaign model choice and BYOK speech keys (LiveKit plugins for OpenAI, Deepgram, ElevenLabs) are possible next steps.

## Vapi assistants in LiveKit calls

Keep LiveKit selected as the voice backend, connect Vapi under **Settings → Integrations → Telephony**, and choose **Connect Vapi bridge** in **Your own LiveKit**. On first save, the app generates a webhook secret if the field is blank. Connecting the bridge uses the saved secret to configure the Vapi SIP address and creates a LiveKit outbound trunk. Link an assistant from the assistant’s **Voice** page. Agents without a linked assistant use the LiveKit worker. A failed bridge dial also falls back to the worker.

When the dashboard runs on localhost, set `VAPI_WEBHOOK_ORIGIN` to the public HTTPS origin that routes the Vapi webhook to this server. A remote LiveKit worker also needs a reachable app URL.

Set **Takes calls** to **Inbound** or **Both** on the linked agent, then select **Make Gatekeeper**. An inbound campaign can use the workspace default Gatekeeper or select the agent explicitly under **Setup → Voice agent**. Use **Test call** to open the browser call.

The assistant request must carry the signed SIP header for the current session. For a bridged call, the supervisor’s microphone starts muted while the server excludes its track from the assistant’s subscriptions. The customer can hear the supervisor when they hold **Speak**. Vapi end-of-call reports can supply the transcript and cost.

## Chat and Talk setup

An assistant has one **Instructions** field and one data-tool setup, shared across Chat, LiveKit, Vapi and linked campaign calls. Chat models and credentials are configured under Settings → Integrations → AI providers; voice backends and credentials are configured under Settings → Integrations → Telephony. A linked Vapi assistant contributes its model, tools and voice, while its provider prompt is replaced with the compiled assistant instruction. Direct Vapi browser tests join the assistant’s audio in the dashboard with the Vapi Web SDK. A short-lived, assistant-restricted Vapi token is used on the server to create the call.
