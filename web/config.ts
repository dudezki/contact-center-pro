// Public server settings (GET /api/config), fetched once per page load. selfServe says whether sign-up,
// email sign-in and password reset are open (SELF_SERVE=1 on the server, docs/23-self-serve-signup.md).
// demoSite says this is the public demo site (DEMO_SITE_MODE=demo, docs/26-demo-requests.md): visitors request
// their own demo logins instead of choosing a seeded account.
export type PublicConfig = { selfServe: boolean; demoSite?: boolean };
let pending: Promise<PublicConfig> | undefined;
export const publicConfig = () => pending ??= fetch('/api/config')
  .then((response): PublicConfig | Promise<PublicConfig> => response.ok ? response.json() as Promise<PublicConfig> : { selfServe: false })
  .catch((): PublicConfig => ({ selfServe: false }));
