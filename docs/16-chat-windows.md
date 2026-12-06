# Chat windows

Direct messages (server/messages.ts, docs/11-live-updates.md) open in windows over whatever page you are on, instead of on a page of their own.

## How it works

- **Contact list.** The chat button in the header (and the Messages item in the sidebar) opens a full-height drawer on the right (web/ChatList.vue) with a search field and a stack of cards, one per person. Each card shows the person's initials, name, their latest message ("You: …" when it was yours), its time, the unread count, and a green dot while they have the app open. People you have not talked with yet follow under "Start a chat", online people first. The search field filters recent chats by name or latest message, and other people by name or role. Clicking outside the drawer or pressing Escape closes it. "Open full view" goes to the Messages page.
- **Chat windows.** Picking a person opens their chat in a window docked to the bottom right (web/ChatWindows.vue, web/ChatWindow.vue). Each window uses the Assistant's floating-chat shell: 380×540, radius 16, a 48px head with a 24px avatar, the name and role or status on one line, and expand, minimize and close as 30px icon buttons. Click the name or the minus to minimize. A minimized chat is a 52px round head (avatar, green presence dot at the bottom right, red unread badge at the top right, name on hover); click it to open the window again, or use the small close button that shows on hover or focus. Escape minimizes, and closes a minimized chat. Minimizing and opening behave and move like the Assistant's floating chat: the window and its head swap with the same scale-and-fade from the bottom right (the `dock` transition, an opacity fade only under reduced motion), focus moves to the head or the composer, and the other chats slide into place. Enter sends; Shift+Enter adds a line. Consecutive messages from one person within five minutes are grouped under one time, and your last message shows "Seen" once read.
- **Several chats.** Up to three windows sit side by side on wide screens, two under 1100px. Windows that do not fit beside the Command Center's floating chat are kept but hidden, newest shown.
- **New messages.** A message from someone whose window is closed opens it minimized (on desktop), so it stays out of the way. A minimized window does not mark anything read; expanding it does.
- **Unread badge.** While a window is minimized, each message from the other person adds to the red badge on its head (the chat's unread count from the inbox, capped at "99+"). The head's accessible name includes it ("Expand chat with Ana Cruz, 2 unread"); the badge itself is hidden from screen readers so the count is not read twice. Expanding the window reads the chat, which marks it read on the server and clears the badge. With live updates the badge changes as the message arrives; without them it follows the inbox, which is re-read every 30 seconds.
- **Typing.** While the other person types, the open window says "typing…" under their name (green) and shows a bubble with three dots; a minimized head shows three small dots on its bottom-left edge and its tooltip reads "Ana Cruz is typing…". A polite live region outside the window says "Ana Cruz is typing…" to screen readers, once, whether the window is open or minimized. The dots pulse, and stay still under reduced motion. Your own typing never shows to you. Details under "Typing indicator" below.
- **Phone.** The contact list and an open chat fill the screen; one chat at a time. A minimized chat is a round head at the bottom right, to the left of the Command Center button.
- **Bell.** A "New message" notification opens that person's chat window instead of leaving the page.

## The Command Center floating chat

Both live along the bottom right. Chat windows always sit to its left, 20px above the bottom edge: 20px from the right edge when it is hidden, 84px when it is the round button, and 412px when it is open (it is 380px wide). Minimized heads stay next to it, with open windows to their left, 12px apart. Design: Figma file ZSIpUG3JJFqPUjEXnw5edv, page "Chat windows" (scene C and the badge spec). On a phone an open chat window covers the screen, above the floating chat.

## Full-page view

`/workspaces/:workspace/messages` and `/workspaces/:workspace/messages/:member-slug` still open the full-page Messages view (web/Messages.vue), so existing links and bookmarks keep working. The window and the page share the same conversation logic (web/chat.ts).

## Typing indicator

Code: `web/typing.ts` (timings and labels, unit-tested in `tests/ui-logic.test.ts`), `web/dms.ts` (state and signals), `server/messages.ts` (`typing`).

- **Sending.** Each keystroke that leaves text in the box calls `sendTyping`, which posts `POST /api/tenants/:id/messages/:member-slug/typing` at most once every 3 seconds per chat. Emptying the box without sending, switching the expanded view to another chat, or closing or minimizing the window posts `{ stopped: true }`, but only if a signal went out in the last 6 seconds (otherwise the other side has already cleared it). Sending the message posts nothing extra: the message ends "typing…" when it arrives.
- **Relaying.** The server checks the caller like any chat request (active membership, the other person a member of the same workspace, not yourself; 404 otherwise) and emits `dm-typing` `{ from, slug, stopped? }` to the other person's own channel, `t:<tenant>:u:<user>`, which only they may subscribe to. Nothing is stored. The browser never publishes to Ably itself: tokens stay subscribe-only (apart from presence on the online channel), so a signal always passes this check.
- **Showing and clearing.** A signal shows "typing…" for 6 seconds, renewed by the next one. It clears early when their message arrives, when they send "stopped", or when they leave: Ably drops their presence on `t:<tenant>:online` when their tab closes, and anyone who is typing but no longer present is cleared at once.
- **Without live updates** (no `ABLY_API_KEY`, or the connection is down) there is no typing indicator: nothing is sent and nothing shows. A polling fallback would mean a request every few seconds from every open chat to show something this short-lived, so it is left out on purpose.
- **Group chats.** Chats are one-to-one today. `typingLabel` already says "Ana Cruz and Leo Tan are typing…" and "Several people are typing…" for when there are more people in a chat.

## Privacy

Nothing about access changed. The server lets each person read only messages they sent or received, and a chat window reads through the same endpoint as the page. Slugs in links are names, not access.

## Online presence

When live updates are on, each browser enters Ably presence on `t:<tenant>:online`; the token grants presence there for that member's own id only, so nobody can appear online as someone else. Members of a workspace can already see each other in the people list, so presence adds only "has the app open". Without live updates no one shows as online. The inbox endpoint now includes each person's member id so the browser can match presence to people.

## Checks

scripts/browser-check.ts opens the list, starts a chat, sends a message, minimizes, expands and closes the window on desktop, opens the full-page view by link, and reads the message on a phone, where the chat fills the screen.
