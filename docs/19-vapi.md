# Vapi assistants

Vapi is an optional voice backend for a workspace's AI Layer agents. LiveKit remains the normal worker backend; Vapi is bridged for direct browser tests and inbound or outbound phone calls.

## Integration

- Store the workspace Vapi private key as an encrypted telephony integration credential.
- Save a webhook secret and public HTTPS origin for Vapi callbacks.
- Sync assistant IDs and numbers from the workspace's Vapi account.
- Link at most one Vapi assistant to an AI Layer agent.
- **Create in Vapi** (AI Layer agent → Voice): makes a new assistant in the workspace's Vapi account and links it. It is named after the agent (nickname · name, at most 40 characters) and greets with the agent's inbound greeting. It copies the model, tools, voice and transcriber from a template assistant (one picked, else the workspace default, else Vapi's defaults with OpenAI gpt-4o-mini), never its prompt. Admins only (`POST /api/tenants/:id/ai-agents/:agent/voice/vapi`, body `{ templateId }`); audited as `ai_agent.vapi_created`.
- The AI Layer agent's single shared **Instructions** field controls behavior for Chat, LiveKit, Vapi and linked campaign calls. Vapi's system prompt is replaced per call; the linked assistant supplies its model, tools and voice.

The assistant's system prompt is always replaced with the compiled AI Layer instructions and call context. The app also controls the first message and call length. Model, tools and voice settings remain configured in the tenant's Vapi dashboard. If the assistant cannot be loaded or has no model, the call fails rather than silently using a conflicting provider prompt. The summary shown in the dashboard excludes prompts and API keys.

## Bridge and calls

The bridge creates or updates the Vapi SIP configuration and LiveKit outbound trunk. Campaign context is compiled into the shared AI Layer instructions; provider prompt variables are not used.

- Browser tests use a short-lived Vapi token restricted to the linked assistant.
- Phone webhook reports create or update voice sessions and call transcript lines.
- A supervisor can briefly hold the customer-facing microphone path while speaking over the call.
- End-of-call reports may update the transcript and call cost.
- If bridge setup or dialing fails, the app may fall back to the LiveKit worker.

## Security

Only authenticated workspace admins can connect Vapi or change an assistant link. Provider credentials stay server-side and encrypted. Incoming webhooks must have a valid signature and a recognized tenant number or call session. Unknown calls are rejected; raw provider errors and credentials are never sent to the browser.

Webhook origin and adapter behavior live in `server/vapi.ts`, `server/vapi-bridge.ts`, `server/telephony-providers.ts` and migration `026_vapi.sql`.
