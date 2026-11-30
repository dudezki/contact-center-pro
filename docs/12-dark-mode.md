# Light and dark mode

- The app follows the device's light or dark setting until the person picks one with the sun/moon switch at the top right of the top bar (workspace, platform and workspace-list pages).
- The choice is kept in the browser's localStorage under `cc-theme` (`light` or `dark`). If storage is blocked the switch still works for the visit. Nothing is stored on the server.
- `web/theme.ts` sets `data-theme` on `<html>` only for an explicit choice. `web/style.css` defines the dark tokens twice: under `@media (prefers-color-scheme: dark)` guarded by `:root:not([data-theme="light"])`, and under `:root[data-theme="dark"]`.
- Colours come from the tokens on `:root`. Use a token (or add one in all three places) rather than a literal colour, so both themes stay readable. Text on `--ink` fills uses `--on-ink`; text on `--signal` fills uses `--on-signal`.
- Drawers share one shadow: `--drawer-shadow` (right-hand drawers: every QuickView panel and the chat list) and `--drawer-shadow-left` (the phone menu). Both are subtle in light mode and stronger in dark mode, where a light shadow would not show. Tints that must follow a theme switch without a redraw, such as the Quality waveform selection, are written as CSS (`color-mix(in srgb, var(--signal) 16%, transparent)`) rather than read once from the tokens.
- The sign-in page's promo panel is dark in both themes by design.
- The CSP blocks inline scripts, so the saved theme is applied when the app script loads. A person whose saved choice differs from the device setting may see a brief flash of the device theme on a hard reload.

## Command Center input

In the chat state the Command Center fills the stage below the top bar (`.stage:has(.cc-page)` is a flex column), so the input is pinned to the bottom of the view even when the conversation is short, with a fade over the messages scrolling beneath it.

## Scrollbars

Scrollbars stay hidden until they are used. `web/scrollbars.ts` adds `.cc-scroll-active` to an area while it scrolls (wheel, keys, drag or touch) or while the mouse is within 18px of its scroll edge, then removes it after about 0.9s, and the thumb fades out. The fade is skipped under reduced motion. The track keeps its width, so the layout never shifts.
