// The step planner: a short plan for every Command Center question, shown as a checklist above the answer
// ("Understand the question", "Read Call dashboard", "Write the answer"). It is built by fixed rules before any
// model runs, so every answer has one: with a model, in basic mode, and when a provider fails partway.
//
// The plan is a forecast, not a promise. The activity sink (server/activity.ts) ticks items off as the real
// steps happen: a step whose label an item expects claims it, a read the rules did not foresee claims the
// open "Look up workspace data" item or is added to the list, and an agent hand-off is added as an assignment.
// When the answer is finished, items that never ran are marked skipped, never done. Labels hold tool and file
// names only, nothing from the person's data, because the plan is streamed and saved on the chat turn.
import { randomUUID } from 'node:crypto';
import { topicsFor, topicTools, type Topic } from './basic.ts';

export type PlanKind = 'think' | 'file' | 'page' | 'read' | 'agent' | 'answer';
export type PlanStatus = 'pending' | 'running' | 'done' | 'skipped' | 'error';
export type PlanItem = {
  id: string; kind: PlanKind; label: string; status: PlanStatus;
  /** The step label that ticks this item off; `*` takes the first unforeseen read. */
  expects?: string;
  /** The activity step that carried the item out, so the log can nest an agent's steps under it. */
  step?: string;
  /** Not in the first plan: the assistant took this step on its own. */
  added?: boolean;
  /** For an agent assignment: the agent's display name. */
  agent?: string;
  /** A planned read that an assigned agent carried out instead: that agent's name. */
  via?: string;
};

export const MAX_PLAN = 16;
const LABEL_CHARS = 120;
const clip = (value: string) => value.length > LABEL_CHARS ? value.slice(0, LABEL_CHARS - 1) + '…' : value;
const item = (kind: PlanKind, label: string, extra: Partial<PlanItem> = {}): PlanItem =>
  ({ id: randomUUID(), kind, label: clip(label), status: 'pending', ...extra });

type Source = { name: string; label: string };
type Input = { question: string; files: { name: string }[]; page: { title: string } | null; tools: Source[]; model: boolean };

/** The first plan for a question, from the same keyword rules basic mode uses (server/basic.ts). */
export function planFor({ question, files, page, tools, model }: Input): PlanItem[] {
  const plan = [item('think', 'Understand the question', { status: 'running' })];
  if (page) plan.push(item('page', `Read the page you’re on${page.title ? `: ${page.title}` : ''}`));
  for (const file of files) plan.push(item('file', model ? `Look at ${file.name}` : `Check ${file.name}`, { expects: model ? `Looking at ${file.name}` : `Skipped ${file.name}` }));
  const available = new Set(tools.map((tool) => tool.name));
  const picked = topicsFor(question, available);
  const topics = (picked[0] === 'briefing'
    ? (['conversations', 'calls', 'campaigns', 'leads'] as const).filter((topic) => available.has(topicTools[topic]))
    : picked) as Exclude<Topic, 'briefing'>[];
  for (const topic of topics) {
    const tool = tools.find((entry) => entry.name === topicTools[topic]);
    if (tool) plan.push(item('read', `Read ${tool.label}`, { expects: `Reading ${tool.label}` }));
  }
  // A model picks its own sources, so with one the plan keeps a place for reads the keywords did not foresee.
  if (model && tools.length && !topics.length) plan.push(item('read', 'Look up workspace data as needed', { expects: '*' }));
  plan.push(item('answer', 'Write the answer'));
  return plan;
}

type StepLike = { id: string; kind: string; label: string; status: 'running' | 'done' | 'error'; parent?: string | null; agent?: string; detail?: string };

/** Keeps a plan in step with the activity. `changed` is called with a copy whenever an item moves. */
export function createPlanTracker(changed: (plan: PlanItem[]) => void) {
  let plan: PlanItem[] = [];
  const publish = () => changed(plan.map((entry) => ({ ...entry })));
  const set = (entry: PlanItem | undefined, status: PlanStatus) => {
    if (!entry || entry.status === status || entry.status === 'done' || entry.status === 'error' || entry.status === 'skipped') return false;
    entry.status = status;
    return true;
  };
  // The first step of any kind means the question was understood; a page in the prompt was read with it.
  const begin = () => {
    let moved = set(plan.find((entry) => entry.kind === 'think'), 'done');
    for (const entry of plan) if (entry.kind === 'page') moved = set(entry, 'done') || moved;
    return moved;
  };
  const status = (step: StepLike): PlanStatus => step.status === 'running' ? 'running' : step.status === 'error' ? 'error' : 'done';

  return {
    get plan() { return plan; },
    start(items: PlanItem[]) { plan = items.slice(0, MAX_PLAN); publish(); },
    /** A step started or finished. An agent's own steps nest under its assignment; one that reads a source the
     *  plan expected ticks that item off as done by the agent. */
    step(step: StepLike) {
      if (!plan.length) return;
      if (step.parent) {
        const planned = plan.find((candidate) => candidate.step === step.id)
          ?? plan.find((candidate) => !candidate.step && candidate.kind === 'read' && candidate.expects === step.label);
        if (!planned) return;
        planned.step = step.id;
        if (step.agent) planned.via = step.agent;
        if (planned.status !== status(step)) { planned.status = status(step); publish(); }
        return;
      }
      let moved = begin();
      let entry = plan.find((candidate) => candidate.step === step.id);
      if (!entry && step.kind === 'agent' && step.status === 'running') {
        const agent = step.label.replace(/^Asking /, '');
        if (plan.length < MAX_PLAN) {
          entry = item('agent', `Assigned to ${agent}`, { step: step.id, agent, added: true });
          plan.splice(plan.findIndex((candidate) => candidate.kind === 'answer'), 0, entry);
        }
      } else if (!entry && (step.kind === 'read' || step.kind === 'file')) {
        entry = plan.find((candidate) => !candidate.step && candidate.expects === step.label)
          ?? (step.kind === 'read' ? plan.find((candidate) => !candidate.step && candidate.expects === '*') : undefined);
        if (entry?.expects === '*') entry.label = clip(step.label.replace(/^Reading /, 'Read '));
        if (!entry && step.kind === 'read' && plan.length < MAX_PLAN) {
          entry = item('read', step.label.replace(/^Reading /, 'Read '), { added: true });
          plan.splice(plan.findIndex((candidate) => candidate.kind === 'answer'), 0, entry);
        }
        if (entry) entry.step = step.id;
      }
      if (entry && entry.status !== status(step)) { entry.status = status(step); moved = true; }
      if (moved) publish();
    },
    /** An agent hand-off finished: planned reads of the sources it used are done, by that agent. */
    credit(sources: string[], agent: string) {
      let moved = false;
      for (const source of sources) {
        const planned = plan.find((candidate) => candidate.kind === 'read' && candidate.status === 'pending' && candidate.expects === `Reading ${source}`);
        if (planned) { planned.status = 'done'; planned.via = clip(agent); moved = true; }
      }
      if (moved) publish();
    },
    /** Answer text started streaming (or was taken back: it was a note before a tool call). */
    writing(on: boolean) {
      if (!plan.length) return;
      const answer = plan.find((entry) => entry.kind === 'answer');
      const moved = begin();
      if (answer && (answer.status === 'pending' || answer.status === 'running') && answer.status !== (on ? 'running' : 'pending')) {
        answer.status = on ? 'running' : 'pending';
        publish();
      } else if (moved) publish();
    },
    /** The answer is complete: what never ran is skipped. Returns the final plan to save. */
    finish(ok: boolean) {
      begin();
      for (const entry of plan) {
        if (entry.kind === 'answer') entry.status = ok ? 'done' : 'error';
        else if (entry.status === 'pending') entry.status = 'skipped';
        else if (entry.status === 'running') entry.status = ok ? 'done' : 'error';
      }
      publish();
      return plan.map((entry) => ({ ...entry }));
    },
  };
}
