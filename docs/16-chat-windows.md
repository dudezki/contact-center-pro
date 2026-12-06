# Chat windows

Direct messages (server/messages.ts, docs/11-live-updates.md) open in windows over whatever page you are on, instead of on a page of their own.

## How it works

- **Contact list.** The chat button in the header (and the Messages item in the sidebar) opens a full-height drawer on the right (web/ChatList.vue) with a search field and a stack of cards, one per person. Each card shows the person's initials, name, their latest message ("You: …" when it was yours), its time, the unread count, and a green dot while they have the app open. People you have not talked with yet follow under "Start a chat", online people first. The search field filters recent chats by name or latest message, and other people by name or role. Clicking outside the drawer or pressing Escape closes it. "Open full view" goes to the Messages page.
- **Chat windows.** Picking a person opens their chat in a window docked to the bottom right (web/ChatWindows.vue, web/ChatWindow.vue). Each window uses the Assistant's floating-chat shell: 380×540, radius 16, a 48px head with a 24px avatar, the name and role or status on one line, and expand, minimize and close as 30px icon buttons. Click the name or the minus to minimize. A minimized chat is a 52px round head (avatar, green presence dot at the bottom right, red unread badge at the top right, name on hover); click it to open the window again, or use the small close button that shows on hover or focus. Escape minimizes, and closes a minimized chat. Minimizing and opening behave and move like the Assistant's floating chat: the window and its head swap with the same scale-and-fade from the bottom right (the `dock` transition, an opacity fade only under reduced motion), focus moves to the head or the composer, and the other chats slide into place. Enter sends; Shift+Enter adds a line. Consecutive messages from one person within five minutes are grouped under one time, and your last message shows "Seen" once read.
- **Several chats.** Up to three windows sit side by side on wide screens, two under 1100px. Windows that do not fit beside the Command Center's floating chat are kept but hidden, newest shown.
- **New messages.** A message from someone whose window is closed opens it minimized (on desktop), so it stays out of the way. A minimized window does not mark anything read; expanding it does.
- **Phone.** The contact list and an open chat fill the screen; one chat at a time. A minimized chat is a round head at the bottom right, to the left of the Command Center button.
- **Bell.** A "New message" notification opens that person's chat window instead of leaving the page.

## The Command Center floating chat

Both live along the bottom right. Chat windows always sit to its left, 20px above the bottom edge: 20px from the right edge when it is hidden, 84px when it is the round button, and 412px when it is open (it is 380px wide). Minimized heads stay next to it, with open windows to their left, 12px apart. Design: Figma file ZSIpUG3JJFqPUjEXnw5edv, page "Chat windows" (scene C and the badge spec). On a phone an open chat window covers the screen, above the floating chat.

## Full-page view

`/workspaces/:workspace/messages` and `/workspaces/:workspace/messages/:member-slug` still open the full-page Messages view (web/Messages.vue), so existing links and bookmarks keep working. The window and the page share the same conversation logic (web/chat.ts).

## Privacy

Nothing about access changed. The server lets each person read only messages they sent or received, and a chat window reads through the same endpoint as the page. Slugs in links are names, not access.

## Online presence

When live updates are on, each browser enters Ably presence on `t:<tenant>:online`; the token grants presence there for that member's own id only, so nobody can appear online as someone else. Members of a workspace can already see each other in the people list, so presence adds only "has the app open". Without live updates no one shows as online. The inbox endpoint now includes each person's member id so the browser can match presence to people.

## Checks

scripts/browser-check.ts opens the list, starts a chat, sends a message, minimizes, expands and closes the window on desktop, opens the full-page view by link, and reads the message on a phone, where the chat fills the screen.
