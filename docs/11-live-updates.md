# Live updates and notifications

Pages hear about changes over a WebSocket instead of polling the API. Notifications tell a member about things that concern them. Code: `server/realtime.ts`, `server/outbox.ts`, `server/notifications.ts`, `web/realtime.ts`, `web/notifications.ts`, `web/NotificationBell.vue`.

## Why Ably

Vercel Functions do support WebSockets (GA October 2026), but they come with three limits:

- A connection closes when the function reaches its maximum duration: 5 minutes on Hobby, 13 minutes on Pro.
- A connection only reaches the users on its own instance, so broadcasting would need Redis.
- An open socket keeps the instance's memory billed.

Instead, the API publishes to [Ably](https://ably.com) over REST after each write commits, and every browser holds a single WebSocket to Ably. Ably's free package allows 6M messages a month, 500 concurrent connections and 500 channels. Ably is behind one small module on each side, so moving to Vercel WebSockets plus Redis later would only change `server/realtime.ts` and `web/realtime.ts`.

## Configuration

| Variable | Where | Purpose |
| --- | --- | --- |
| `ABLY_API_KEY` | Server only (Vercel environment variables) | The Ably key, `appId.keyId:secret`. It needs Publish, Subscribe and Presence. It can be limited to the resource `t:*`. It is never sent to the browser. |
| `ABLY_REST_URL` | Optional | Overrides the REST host. The check uses this to point at its stand-in. |

If `ABLY_API_KEY` is unset, everything polls exactly as before. If the key is set but Ably can't be reached, the browser also keeps polling until the connection comes back.

You can also turn on **Revocable tokens** for the key in Ably. The server then revokes a member's tokens when their role or membership changes. Without it, tokens expire within 5 minutes and renew with the new rights.

## Channels and tokens

`GET /api/tenants/:id/realtime` checks membership like any other workspace request. It then returns a token request signed with the key, which the browser exchanges with Ably. The token names exactly these channels:

| Channel | Who may subscribe | Events |
| --- | --- | --- |
| `t:<tenant>:all` | Every member | `context` (role, plan, members or settings changed), `campaigns`, `conversations` |
| `t:<tenant>:floor` | Roles that see the whole call floor (calls permission, not agents) | `floor`, the full floor snapshot |
| `t:<tenant>:u:<user>` | That member only | `notification`, `read`, `exports`, `floor` (an agent's own view), `dm`, `dm-read`, `dm-typing` |
| `t:<tenant>:call:<call>` | The person barged into that call | `barge`, the call and its transcript |
| `t:<tenant>:pulse` | Call viewers, demo only | Presence (see below) |

Tokens last 5 minutes and renew through the same endpoint. That re-checks membership, so a removed member loses access when their token next renews. A barge asks for a fresh token so that the call's channel is included.

**Payload rules:**
- Signals (`context`, `campaigns`, `conversations`, `exports`, `read`) carry no data. The browser re-reads the page's endpoint, which authorizes as usual. At most one re-read happens every 3 seconds, and none while a form is busy.
- `floor`, `barge` and `notification` carry data. They go only to channels whose subscribers would get the same data from the API.
- On `t:<tenant>:floor`, the floor includes each call's `lineId`, which is who may barge. The browser works out its own barge button from it, and the server still checks every barge.
- A payload over 60 KB is replaced with `{ stale: true }`, and the browser re-reads instead.

Events raised inside a transaction are held in `server/outbox.ts` and published only after it commits. A rolled-back change publishes nothing.

## What is live

| Page | Before | Now |
| --- | --- | --- |
| Call dashboard | Re-read every 5 s | Floor pushed on each change (simulator tick, status change, barge) |
| Barge panel | Re-read every 3 s | Transcript and status pushed to the call's channel. It re-reads if nothing arrives for 10 s. |
| Call quick view | Re-read every 5 s | Re-reads only when the floor shows that call changed |
| Campaigns | Re-read every 5 s | Re-reads on a `campaigns` signal (campaign writes, dialing progress) |
| Workspace access check | Every 8 s | On a `context` signal, on tab focus and on reconnect |
| Conversations, Overview | Not refreshed | Re-read on a `conversations` signal |
| Analytics | Not refreshed | Re-read every 60 s while the tab is visible (its figures span calls, leads and scorecards, which have no single signal) |
| Reports | "Refresh to check" | The report is generated right away. The Reports page updates and a notification arrives. |

After a dropped connection comes back, open pages re-read once to catch anything missed.

## Notifications

`dashboard.notifications` (migration 012) is tenant-scoped under row-level security. The API also filters by recipient. Each member keeps their latest 100 notifications. Links are in-app paths only, and the database rejects any other link.

**Sent for:**
- A report is ready.
- A conversation was assigned to you by someone else.
- A call of yours was scored.
- You became a campaign's manager, or were added to it as an agent.
- Your manager joined your call.
- Someone sent you a direct message (migration 015). It links to the chat. Opening that chat marks it read, and it arrives already read while that chat is open on screen.

**Endpoints:**
- `GET /api/tenants/:id/notifications` returns the latest 30 and the unread count.
- `POST /api/tenants/:id/notifications/read` takes `{ ids: [...] }` or `{ all: true }`. Marking read tells the member's other tabs.

The bell sits in the workspace header. Without live updates, the list is re-read every 30 seconds.

## Demo simulator

On Vercel, the simulator used to advance alongside the polling requests. With polling gone, the open Call dashboards and Campaigns pages of a workspace pick one tab by Ably presence on `t:<tenant>:pulse`. That tab sends `GET /api/tenants/:id/pulse` every 4 seconds while it is visible. That is one light request per workspace, however many people are watching. It applies only with `DEMO_SIMULATION=1`. Real call events would publish from their own webhooks instead.

## Limits

- A removed member can keep receiving signals and their own channel until their token expires (at most 5 minutes), unless revocable tokens are on.
- Ably's free package caps concurrent connections at 500. Each open browser tab holds one.

## Direct messages

The **Messages** page in the sidebar lets any active member chat one-to-one with any other active member of the same workspace. It is not tied to a plan. The code is in `server/messages.ts`, `web/dms.ts` and `web/Messages.vue`, and the table is in migration 013.

**Access**
- Messages are tenant-scoped under row-level security.
- The API returns only messages the caller sent or received. Asking for someone else's chat with the same person returns only your own messages with them.
- Messages are never edited. Each one is 1 to 2,000 characters.
- You cannot message yourself, someone in another workspace, or a member whose access was removed. An existing chat with a removed member stays readable.

**Endpoints**
- `GET /api/tenants/:id/messages` returns the inbox: one row per person with the last message and unread count, plus everyone you can start a chat with.
- `GET /api/tenants/:id/messages/:member-slug` returns the latest 100 messages, oldest first. Opening a chat marks what you received in it as read.
- `POST /api/tenants/:id/messages/:member-slug` with `{ body }` sends a message.

**Live updates**
- A new message is pushed as `dm` to both people's own channels, naming the other person, so open chats, inboxes and the sidebar's unread count update.
- Reading a chat sends `dm-read` to both people. The sender's last message then shows "Seen".
- While someone types, `POST /api/tenants/:id/messages/:member-slug/typing` (at most every 3 seconds, or `{ stopped: true }`) sends `dm-typing` to the other person's own channel only. It is never stored. See docs/16-chat-windows.md, "Typing indicator".
- Without live updates, an open chat is re-read every 5 seconds and the inbox every 30 seconds. There is no typing indicator.

The page address uses the other member's slug, for example `/workspaces/:id/messages/ana-cruz`. That slug is a name, not an access check.
