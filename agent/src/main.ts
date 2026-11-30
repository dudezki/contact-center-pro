// Contact Center voice agent: a LiveKit Agents worker that answers real calls for a campaign's AI agent.
// See docs/15-voice-agent.md. It holds no workspace data or credentials of its own: each call starts by asking the
// app (CC_API_URL) for that campaign's instructions, and posts the transcript and the end of the call back.
//   - Browser test calls: the app dispatches this agent with a signed start token in the job metadata.
//   - Phone calls: a LiveKit SIP dispatch rule sends the call here; the dialed number names the campaign.
//   - Either way, when the agent is linked to a Vapi assistant the app may dial that assistant into the room instead
//     and answer `handoff: 'vapi'`: this worker then leaves without speaking, and Vapi's reports end the session.
import { fileURLToPath } from 'node:url';
import { ParticipantKind } from '@livekit/rtc-node';
import { type JobContext, ServerOptions, cli, defineAgent, inference, log, voice } from '@livekit/agents';
import { api } from './api.ts';

const agentName = process.env.VOICE_AGENT_NAME || 'cc-voice-agent';

type Started = Awaited<ReturnType<typeof api.start>>;

async function startSession(ctx: JobContext): Promise<Started | undefined> {
  const metadata = (() => { try { return JSON.parse(ctx.job.metadata || '{}'); } catch { return {}; } })();
  const room = ctx.room.name ?? '';
  if (typeof metadata.voiceToken === 'string') return api.start({ voiceToken: metadata.voiceToken, room });
  // No start token: this must be a phone call. Wait for the caller to see which number they dialed.
  const caller = await ctx.waitForParticipant();
  if (caller.kind !== ParticipantKind.SIP) return undefined;
  const dialedNumber = caller.attributes['sip.trunkPhoneNumber'] ?? '';
  const callerNumber = caller.attributes['sip.phoneNumber'] ?? '';
  return api.start({ dialedNumber, callerNumber, room });
}

export default defineAgent({
  entry: async (ctx: JobContext) => {
    const logger = log();
    await ctx.connect();
    const started = await startSession(ctx).catch((error) => {
      logger.warn({ code: (error as Error).message }, 'session_start_refused');
      return undefined;
    });
    if (!started) {
      // Not a call we may answer (unknown number, used or expired token): leave without speaking.
      ctx.shutdown('session_refused');
      return;
    }
    if (started.handoff === 'vapi') {
      logger.info({ sessionId: started.sessionId }, 'handed_off_to_vapi');
      ctx.shutdown('handed_off');
      return;
    }
    const { sessionId, sessionToken, agent: config } = started;
    const events = api.events(sessionId, sessionToken);

    const session = new voice.AgentSession({
      stt: new inference.STT({ model: config.models.stt, language: config.models.language }),
      llm: new inference.LLM({ model: config.models.llm }),
      tts: new inference.TTS({ model: config.models.tts, voice: config.models.voice }),
      ttsTextTransforms: ['filter_markdown', 'filter_emoji'],
    });

    // Every finished turn, from either side, goes to the transcript in the app.
    session.on(voice.AgentSessionEventTypes.ConversationItemAdded, (event) => {
      const item = event.item;
      if (item.type !== 'message') return;
      const text = item.textContent?.trim();
      if (!text || (item.role !== 'user' && item.role !== 'assistant')) return;
      events.line(item.role === 'user' ? 'caller' : 'agent', text);
    });
    session.on(voice.AgentSessionEventTypes.Close, () => events.end('hung_up'));
    ctx.addShutdownCallback(async () => { await events.end('ended'); });

    await session.start({
      agent: new voice.Agent({ instructions: config.instructions }),
      room: ctx.room,
      inputOptions: { closeOnDisconnect: true, deleteRoomOnClose: true },
    });
    if (config.speaksFirst !== false) session.say(config.greeting);
    // The profile's longest call: say goodbye and leave when it is reached.
    const limit = Math.min(Math.max(Number(config.maxCallSeconds) || 600, 60), 1800);
    const timer = setTimeout(() => {
      void session.say('I need to end the call here. Thank you for your time. Goodbye.').waitForPlayout()
        .catch(() => {}).finally(() => { void events.end('time_limit'); ctx.shutdown('time_limit'); });
    }, limit * 1000);
    ctx.addShutdownCallback(async () => { clearTimeout(timer); });
  },
});

if (process.env.CC_WORKSPACE_ID) void api.ping().then(() => console.info('voice_worker_checked_in'), (error) => console.warn('voice_worker_ping_failed', (error as Error).message));

cli.runApp(new ServerOptions({ agent: fileURLToPath(import.meta.url), agentName }));
