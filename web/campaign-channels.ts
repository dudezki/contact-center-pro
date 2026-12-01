// The channels a campaign can run on, in the order the "New campaign" menu lists them (web/NewCampaignMenu.vue) and
// the create form offers them. Inbound and outbound calls are built; the others are planned for a later phase and show
// as "Coming soon". Making one available needs its create form and server support (server/campaigns.ts), then
// `available: true` here.
export type CampaignChannel = 'inbound' | 'outbound' | 'email' | 'sms' | 'social';

export const campaignChannels: { key: CampaignChannel; label: string; note: string; icon: string; available: boolean }[] = [
  { key: 'inbound', label: 'Inbound calls', note: 'Callers dial your number and wait in a queue. Nothing is dialed out.', icon: 'inbound', available: true },
  { key: 'outbound', label: 'Outbound calls', note: 'AI or human agents call a contact list in bulk, at the pace you set.', icon: 'outbound', available: true },
  { key: 'email', label: 'Email marketing', note: 'Send email sequences to a contact list and follow up on replies.', icon: 'mail', available: false },
  { key: 'sms', label: 'SMS', note: 'Text a contact list and handle the replies in conversations.', icon: 'sms', available: false },
  { key: 'social', label: 'Social media', note: 'Plan posts and answer comments and messages across your channels.', icon: 'social', available: false },
];
