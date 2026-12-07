// The Command Center's activity log: what the assistant is doing while it answers, shown in the conversation
// the way chat and coding agents show their steps ("Reading Call dashboard", "Reading screenshot.png").
// Shared by the assistant loop (server/assistant.ts) and agent hand-offs from Assistants: an agent's own
// steps carry `parent` (the id of the step that called the agent) and `agent` (its display name), so the
// conversation nests them as that agent's sub-thread.
//
// Steps hold labels and short details only, never tool results or file contents, because they are streamed to
// the browser and saved on the chat turn.
import { randomUUID } from 'node:crypto';
import { createPlanTracker, type PlanItem } from './planner.ts';

export type StepKind = 'read' | 'file' | 'agent' | 'note' | 'error';
export type StepStatus = 'running' | 'done' | 'error';
export type Step = {
  id: string; kind: StepKind; label: string; status: StepStatus;
  parent?: string | null; agent?: string; detail?: string;
  startedAt: string; endedAt?: string;
};

// What the assistant streams to the browser, one JSON object per line (application/x-ndjson).
export type ActivityEvent =
  | { type: 'step'; step: Step }
  | { type: 'thinking'; text: string }
  | { type: 'text'; text: string }
  | { type: 'discard' }
  | { type: 'plan'; plan: PlanItem[] };

export const MAX_STEPS = 60;
const LABEL_CHARS = 120;
const DETAIL_CHARS = 500;
const THINKING_CHARS = 20_000;

const clip = (value: string, size: number) => value.length > size ? value.slice(0, size - 1) + '…' : value;

/** Finishes a running step; `id` is the step's id, for nesting an agent's steps under it with `child`. */
export type Finish = ((status?: Exclude<StepStatus, 'running'>, detail?: string) => Step) & { readonly id: string };

export interface Activity {
  /** Starts a step and returns a function that finishes it. */
  start(kind: StepKind, label: string, detail?: string): Finish;
  /** Records a finished step, such as a note between tool calls. */
  note(label: string, detail?: string, kind?: StepKind): Step;
  thinking(text: string): void;
  text(text: string): void;
  /** Drops the answer text streamed so far: it was a note before a tool call, not the answer. */
  discard(): void;
  /** A sink for an agent called by this step: its steps nest under `parent` and name the agent. */
  child(parent: string, agent: string): Activity;
  /** Starts the question's plan (server/planner.ts); later steps tick it off. */
  plan(items: PlanItem[]): void;
  /** Credits planned reads to an agent that read those sources during its hand-off. */
  credit(sources: string[], agent: string): void;
  /** Closes the plan when the answer is done and returns it to save. */
  finishPlan(ok: boolean): PlanItem[];
  readonly steps: Step[];
  readonly thought: string;
}

export function createActivity(send: (event: ActivityEvent) => void = () => {}): Activity {
  const steps: Step[] = [];
  const state = { thought: '', writing: false };
  const tracker = createPlanTracker((plan) => send({ type: 'plan', plan }));
  const make = (parent: string | null, agent: string | undefined): Activity => {
    const emit = (step: Step) => { send({ type: 'step', step: { ...step } }); tracker.step(step); };
    const record = (kind: StepKind, label: string, status: StepStatus, detail?: string): Step => {
      const step: Step = { id: randomUUID(), kind, label: clip(label, LABEL_CHARS), status, startedAt: new Date().toISOString(),
        ...(parent ? { parent } : {}), ...(agent ? { agent } : {}), ...(detail ? { detail: clip(detail, DETAIL_CHARS) } : {}) };
      if (status !== 'running') step.endedAt = step.startedAt;
      // Past the cap the step still streams but is not kept, so a runaway loop cannot grow the saved chat.
      if (steps.length < MAX_STEPS) steps.push(step);
      emit(step);
      return step;
    };
    return {
      start(kind, label, detail) {
        const step = record(kind, label, 'running', detail);
        return Object.assign((status: Exclude<StepStatus, 'running'> = 'done', finished?: string) => {
          step.status = status;
          step.endedAt = new Date().toISOString();
          if (finished) step.detail = clip(finished, DETAIL_CHARS);
          emit(step);
          return step;
        }, { id: step.id });
      },
      note: (label, detail, kind = 'note') => record(kind, label, 'done', detail),
      thinking(text) {
        if (!text || state.thought.length >= THINKING_CHARS) return;
        const part = text.slice(0, THINKING_CHARS - state.thought.length);
        state.thought += part;
        send({ type: 'thinking', text: part });
      },
      text: (text) => {
        if (!text) return;
        send({ type: 'text', text });
        if (!parent && !state.writing) { state.writing = true; tracker.writing(true); }
      },
      discard: () => { send({ type: 'discard' }); if (!parent) { state.writing = false; tracker.writing(false); } },
      plan: (items) => tracker.start(items),
      finishPlan: (ok) => tracker.finish(ok),
      credit: (sources, agent) => tracker.credit(sources, agent),
      child: (id, name) => make(id, clip(name, 60)),
      get steps() { return steps; },
      get thought() { return state.thought; },
    };
  };
  return make(null, undefined);
}
