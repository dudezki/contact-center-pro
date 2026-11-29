// Settings, Integrations is split into one tab per category, each at its own address:
// /workspaces/:workspace/integrations/:tab. The bare /integrations address opens the first tab.
export const integrationTabs = [
  { key: 'assistant', label: 'Assistant', subtitle: 'The language model behind the Command Center assistant. Keys are stored encrypted and never shown again.' },
  { key: 'enrichment', label: 'Data providers', subtitle: 'The sources contact enrichment can use. Keys are stored encrypted for this workspace only.' },
  { key: 'telephony', label: 'Telephony', subtitle: 'The carriers and voice agents that carry this workspace’s calls. Secrets are stored encrypted and never shown again.' },
  { key: 'numbers', label: 'Phone numbers', subtitle: 'Numbers synced from connected telephony providers, and where each one routes.' },
  { key: 'webhooks', label: 'Webhooks', subtitle: 'The latest signed events telephony providers have sent to this workspace.' },
] as const;
export type IntegrationTab = (typeof integrationTabs)[number]['key'];
export const isIntegrationTab = (value: string | undefined): value is IntegrationTab =>
  integrationTabs.some((tab) => tab.key === value);
