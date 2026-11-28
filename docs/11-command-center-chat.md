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

## Basic mode (no language model)

If the workspace has no model, meaning no platform `ANTHROPIC_API_KEY` and no provider chosen in Settings, Integrations, the assistant still answers in basic mode (`server/basic.ts`). Without a model, answers come from fixed rules:

- Keywords in the question pick topics: calls and queues, campaigns, leads, quality, team performance, prospecting, contacts, conversations, or a briefing. Only topics the caller's role and plan allow are considered.
- Each topic runs the same read-only tool as the model would, as the caller, and fixed templates summarize the result. Contact details and ids are never included.
- A question that matches no topic gets a list of what basic mode can answer.
- The page and the floating chat show a "Basic mode" badge. Admins get a link to Settings, Integrations to connect a model.
- Basic answers are audited as `assistant.ask_basic`, share the per-person rate limit, and are saved to chat sessions like any other answer.
