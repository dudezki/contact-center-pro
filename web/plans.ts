// Public plans shown on the home page and the sign-up page. Marketing copy only: what a workspace may use is
// decided on the server by dashboard.plans (server/policy.ts), never by this list. Prices are placeholders.
export type PlanKey = 'basic' | 'pro' | 'enterprise';

export type PublicPlan = {
  key: PlanKey;
  name: string;
  tagline: string;
  price: { monthly: string; annual: string; unit: string };
  cta: string;
  featured?: boolean;
  intro: string;
  features: string[];
};

export const plans: PublicPlan[] = [
  {
    key: 'basic', name: 'Basic', tagline: 'Stand up a floor this afternoon.',
    price: { monthly: 'Free', annual: 'Free', unit: 'for 14 days · no card' },
    cta: 'Start free trial', intro: 'Everything a small team needs to answer customers:',
    features: [
      'Up to 5 seats in one workspace',
      'Unified inbox for chat, voice and email',
      'Live overview of queues and agents',
      'Command Center AI assistant',
      'Role-based access: admin to viewer',
      'Sandbox telephony to try calls safely'
    ]
  },
  {
    key: 'pro', name: 'Pro', tagline: 'Run inbound and outbound at scale.', featured: true,
    price: { monthly: '$59', annual: '$49', unit: 'per seat / month' },
    cta: 'Choose Pro', intro: 'Everything in Basic, plus:',
    features: [
      'Up to 50 seats',
      'Inbound and outbound campaigns',
      'Global dialer with caller IDs and credits',
      'Assistants: voice agents and Gatekeepers',
      'CRM, lead stages and data enrichment',
      'Quality scorecards and call records',
      'Bring your own carrier and AI models'
    ]
  },
  {
    key: 'enterprise', name: 'Enterprise', tagline: 'Your brand, your clients, one platform.',
    price: { monthly: 'Custom', annual: 'Custom', unit: 'volume pricing' },
    cta: 'Talk to sales', intro: 'Everything in Pro, plus:',
    features: [
      'White label: your name, logo and domain',
      'Unlimited client workspaces, each walled off',
      'HR, schedules and finance incentives',
      'Analytics exports and performance reviews',
      'Supervisor barge and live floor control',
      'Your own LiveKit and Vapi deployments',
      'Onboarding and migration help'
    ]
  }
];

export const planByKey = (key: string | null | undefined) => plans.find((plan) => plan.key === key);
