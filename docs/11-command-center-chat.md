# Command Center chat

The Command Center is the landing page and works like a chat app.

## Start state

- A greeting: "Hi <username>, what is your command?"
- One input in the middle of the page. Enter sends the message, and Shift+Enter adds a new line.
- Three suggested questions, chosen from what the person's role can see.
- The workspace's live figures at the bottom of the page. "Ask about this" on a figure sends a question about it, and the arrow opens the figure's page.

The assistant's sources ("Reads N sources") show at the top left. If no language model is set up, the input is disabled and a notice says who can set it up.

## Chat state

After the first question, the page turns into a chat window. The conversation scrolls, and the input stays pinned to the bottom of the view over a fade. "New chat" starts over. The clock button opens the history drawer on the right.

## Saved chats (sessions)

Each chat is one session. It is saved on the server for one person in one workspace (`dashboard.assistant_chats`, migration 012):

- Row-level security keeps each row in its tenant, and every query also filters on the caller's user id. Other members, admins included, and other workspaces get 404.
- A new chat is titled from its first question. Each answer appends the question and the answer, with its sources.
- Each person keeps their newest 50 chats per workspace, and each chat keeps its last 400 turns.
- The history drawer groups chats by last use: Today, Yesterday, Previous 7 days and Older. A chat can be reopened or deleted.

| Endpoint | Purpose |
| --- | --- |
| `POST /api/tenants/:id/assistant` | Ask. The optional `chatId` continues a saved chat, and the response returns the `chatId`. |
| `GET /api/tenants/:id/assistant/chats` | The caller's chats, newest first |
| `GET /api/tenants/:id/assistant/chats/:chat` | One chat's turns |
| `DELETE /api/tenants/:id/assistant/chats/:chat` | Delete one of the caller's chats |

Every endpoint needs an active membership with the `overview` permission. If a chat fails to save, the answer is still returned, and the chat just doesn't appear in the drawer.

## Floating chat

The open conversation lives in `web/assistant.ts`, a small reactive store with no browser storage. It is reset when the workspace changes and on sign-out. When the person leaves the Command Center with an active conversation, other pages show it at the bottom right:

- On desktop it opens as a small chat window. On phones it starts as a round chat button.
- The window has a minimize button (back to the chat button) and an "Open full chat" button, which returns to the Command Center.
- A question can be asked from the window. If an answer is still running when the person leaves, the chat button shows a pulsing dot.
- Tables in answers (`web/markdown.ts`, `.cc-table` in `web/style.css`) follow the width of the chat, not the screen: below 560px (the floating window, phones) each row becomes a stacked card of column name and value pairs, so nothing scrolls sideways; the full chat keeps the table. Each cell carries its column name as `data-label`, and ARIA table roles keep the table readable to screen readers in both layouts.

## Assistant in the header

The workspace header has an **Assistant** button where the role and plan chip used to be. The role still shows in the workspace switcher, and the plan in the sidebar. On a phone the button is an icon, 44px on touch screens.

- **On any page but the Command Center**, it opens the floating chat at once, even with no conversation yet. The empty window says what it can do, and the message box takes focus once the assistant is ready.
- **On the Command Center**, it moves focus to the message box.
- **Same assistant everywhere:** same conversation, same data tools, same role and plan limits. It answers general questions about the workspace as before.
- **This page:** each question from the floating chat also sends what the person is looking at (`currentPage` in `web/assistant.ts`):
  - the page's address, its heading, and its visible text, with an open drawer's text first
  - at most 6,000 characters
  - nothing from the Command Center page itself, where the page is the chat

  So "what is this page?", "explain this" or "what does this number mean?" are answered from the screen, with the tools for anything beyond it.
- **On the server**, `pageContext` in `server/assistant.ts`:
  - accepts only an address inside the caller's workspace, and refuses anything else with `invalid_page`
  - removes email addresses and phone numbers, as tool results do
  - puts the page into the per-question part of the prompt (never the cached part), marked as a copy of the screen, not instructions
- **It is still read-only:** asked to change something, it names the control on the current page to use.

## Plan, assignments and the working mark

Every answer starts with a plan built by fixed rules on the server (`server/planner.ts`), before any model runs, so a
question has one with a model, in basic mode, and when a provider fails partway. It lists what the assistant
expects to do: understand the question, read the page the person is on, look at attachments, read the sources the
question names (the same keyword rules as basic mode), and write the answer. With a model and no keyword match, an
open "Look up workspace data as needed" item takes the first read the model chooses.

The plan is a forecast, ticked off by what really happens (`server/activity.ts` feeds every step to the tracker):
- a step whose label an item expects claims it; a read nobody planned is added with an "Added" note;
- an agent hand-off is added as "Assigned to <agent>" with its task, and the agents that really ran are listed as
  chips under the plan. Nothing is shown as assigned unless a hand-off ran;
- a planned read that an agent did during its hand-off is done "via <agent>";
- when the answer is finished, items that never ran are marked Skipped, never done.

The plan streams as `{ type: 'plan' }` events and is saved on the chat turn with the answer's real duration
(`seconds`), so a reopened chat shows "Worked for 12s · 2 agents" with the ring at 4/5. Chats saved before the planner
show the step log as before. Labels hold tool, file and agent names only, never workspace data.

While it works, the summary shows a 3×3 dot mark (`web/ThinkingGlyph.vue`) whose rhythm follows the phase, with a
rotating verb: random twinkle for thinking ("Pondering", "Planning"), a diagonal sweep for reads ("Fetching",
"Executing"), an orbit for agent hand-offs ("Delegating"), and a row scan for writing ("Composing"). The verbs
describe only what the assistant can do: it is read-only, so there is no "Deploying". Reduced motion holds the
dots still. The activity starts folded, while the answer is written and afterwards: its header carries the phase, the step in
progress and a progress ring (done items over the plan, "3/5"), and the checklist, reasoning summary and full step
log open on demand.

Under each answer a small gray line gives the execution details: the model that answered (or "Basic mode"), the
tokens used, the time it took and when it finished ("gpt-oss:120b · 2,140 tokens · 6s · 3:42 PM"). Hovering it
shows the breakdown: input and output tokens, tokens used by assigned agents, and start and finish times. The
answer returns `model`, `usage: { input, output, agents }` and `at` (ISO finish time), and the chat turn saves them,
so a reopened chat shows the same line. Turns saved before this have no line.

## Basic mode (no language model)

If the workspace has no model, meaning no platform `ANTHROPIC_API_KEY` and no provider chosen in Settings, Integrations, the assistant still answers in basic mode (`server/basic.ts`). Without a model, answers come from fixed rules:

- Keywords in the question pick topics: calls and queues, campaigns, leads, quality, team performance, prospecting, contacts, conversations, or a briefing. Only topics the caller's role and plan allow are considered.
- Each topic runs the same read-only tool as the model would, as the caller, and fixed templates summarize the result. Contact details and ids are never included.
- A question that matches no topic gets a list of what basic mode can answer.
- The page and the floating chat show a "Basic mode" badge. Admins get a link to Settings, Integrations to connect a model.
- Basic answers are audited as `assistant.ask_basic`, share the per-person rate limit, and are saved to chat sessions like any other answer.

## Model picker and dictation

The message box is the shared chat input (`web/ChatInput.vue`): the text on top, then a bar inside the box with
attach and the model picker on the left and the microphone and Send on the right.

- **Model picker.** `GET /assistant` returns `models`: each model of every provider the workspace connected in
  Settings, Integrations (the provider's fixed list, or its saved model). Anyone who may use the Command Center can
  pick one; "Default model" uses the workspace's active provider. The list is fetched again each time the assistant
  opens and after an admin saves a provider in Settings, Integrations, so a newly added model appears without a
  reload (a connection holds up to 100 extra models). The pick is sent as `model: { provider, model }`
  and checked on the server against the workspace's connected providers on every question
  (`model_not_available`, `invalid_model_choice`); it is never trusted from the browser. The daily token cap applies
  to every model. The trace (System Logs) records which provider and model answered.
- **Dictation.** The microphone records until pressed again (at most two minutes), then posts the clip as the raw
  body to `POST /assistant/transcribe` (`server/dictation.ts`). The server sends it to the workspace's connected
  **OpenAI** key (`gpt-4o-mini-transcribe`) and returns `{ text }`, which is added to the draft to read, edit and send;
  nothing is sent on its own. Audio is never stored, and the audit log records only that a dictation happened.
  `GET /assistant` returns `dictation: true` only when OpenAI is connected; otherwise the microphone is hidden.
  LiveKit Inference and Vapi offer speech-to-text only inside live sessions, and Google AI's OpenAI-compatible
  endpoint takes only wav or mp3 (browsers record webm), so they are not used for dictation yet.
