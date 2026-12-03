// Public server settings (GET /api/config), fetched once per page load. selfServe says whether sign-up,
// email sign-in and password reset are open (SELF_SERVE=1 on the server, docs/23-self-serve-signup.md).
export type PublicConfig = { selfServe: boolean };
let pending: Promise<PublicConfig> | undefined;
export const publicConfig = () => pending ??= fetch('/api/config')
  .then((response) => response.ok ? response.json() as Promise<PublicConfig> : { selfServe: false })
  .catch(() => ({ selfServe: false }));
