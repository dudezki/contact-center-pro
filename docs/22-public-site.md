# Public home page and sign-up

Signed-out visitors at `/` see the public home page (`web/Home.vue`). Signed-in people at `/` still land on their Command Center, as before. The page needs no session and makes no API calls of its own.

## Routes

| Path | Shows | Notes |
| --- | --- | --- |
| `/` | Home page when signed out; the app when signed in | The 401 from `/api/me` switches the view to `home` (`route()` in `web/App.vue`). Hash links (`#pricing`, `#faq`, and so on) do not re-route. |
| `/login` | Sign-in form | With a session it acts like `/` and opens the app. Sign-out goes here. |
| `/signup?plan=basic\|pro\|enterprise` | Sign-up form, or "Talk to sales" for Enterprise | Opens without a session. An unknown plan falls back to Basic. With self-serve on, Basic and Pro create an account (docs/23). |
| `/verify`, `/forgot-password`, `/reset-password` | Email confirmation and password recovery (`web/AccountFlow.vue`) | Self-serve only. Links carry their token after `#`. |

All of them are in the SPA fallback patterns: `route()` in `web/App.vue`, the static fallback in `server/app.ts` and `spa` in `scripts/build-vercel.ts`.

## Plans

`web/plans.ts` holds the marketing copy for Basic (free for 14 days), Pro and Enterprise (talk to sales). It is copy only: what a workspace may use is still decided by `dashboard.plans` on the server. Prices are placeholders. Basic is the `starter` plan and Pro the `professional` plan; migration 040 added version 2 of both so their modules and seats match this copy (Basic: overview, conversations, calls, 5 seats; Pro: adds analytics, voice, CRM, campaigns, quality and performance, 50 seats). Enterprise is `enterprise`.

## Not built yet

- **Self-serve registration** is built behind `SELF_SERVE=1` ([23-self-serve-signup.md](23-self-serve-signup.md)). With it off the form sends nothing and points people to the live demo, as before.
- **Billing** for Pro (Stripe) and a sales inbox for Enterprise requests: phases 2 and 3 of doc 23. The Enterprise form still sends nothing.
- **White label per tenant** (logo, colours, domain). The home page describes it as an Enterprise feature; today every workspace shows the Lume brand.
