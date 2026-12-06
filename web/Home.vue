<script setup lang="ts">
// Public home page for signed-out visitors at "/". It never calls the API: signed-in people go straight to their
// workspace (web/App.vue, route()), so nothing here depends on a session. Styles live in web/home.css.
import BrandLogo from './BrandLogo.vue';
import Icon from './Icon.vue';
import ThemeToggle from './ThemeToggle.vue';
import { plans } from './plans';
import { nextTick, onMounted, ref } from 'vue';
import './home.css';

const emit = defineEmits<{ go: [path: string] }>();
const annual = ref(true);
// Arriving from another page at /#pricing: the section only exists once this page renders, so scroll to it now.
onMounted(async () => {
  await nextTick();
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
});
const menuOpen = ref(false);

// In-app links stay in the SPA; a modified click (new tab) keeps the browser's own behaviour.
function go(event: MouseEvent, path: string) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  menuOpen.value = false;
  emit('go', path);
}

const providers = ['Twilio', 'Telnyx', 'Vonage', 'Vapi', 'LiveKit', 'Azure Communication Services', 'Claude', 'OpenAI', 'Google AI', 'Ollama', 'Apollo', 'Ably'];

const features = [
  { icon: 'conversations', title: 'One inbox for every channel', text: 'Voice, chat and email land in one queue with owners, notes, history and SLAs. Agents never switch tabs to help a customer.', wide: true },
  { icon: 'agents', title: 'Assistants', text: 'Voice agents, Gatekeepers and data agents with one shared instruction set, a simulator and tools that run with the caller\'s own permissions.' },
  { icon: 'campaigns', title: 'Inbound and outbound campaigns', text: 'Staff campaigns with people and AI agents, attach knowledge and documents, and watch them dial live.' },
  { icon: 'calls', title: 'Global dialer', text: 'Caller IDs, international rules and an append-only credit ledger, on whichever carrier you already pay for.' },
  { icon: 'crm', title: 'CRM and lead stages', text: 'Contacts, prospect lists and lead stages from new to won, with field-level history and one-click enrichment.' },
  { icon: 'quality', title: 'Quality and coaching', text: 'Scorecards, call clips and customer ratings feed agent performance, not a spreadsheet.', wide: true },
  { icon: 'command', title: 'Command Center', text: 'Ask the floor a question in plain words. Answers come from your data, with personal details stripped by code, not by prompt.' },
  { icon: 'hr', title: 'Workforce and HR', text: 'Directory, onboarding, signing and weekly schedules for the people behind the headsets.' },
  { icon: 'finance', title: 'Finance and incentives', text: 'Qualifying points from calls and scorecards turn into incentive quotes your finance team approves.', wide: true }
];

const faqs = [
  { q: 'What happens when the 14-day Basic trial ends?', a: 'Your workspace pauses; nothing is deleted. Pick Pro or talk to us about Enterprise and you carry on where you left off.' },
  { q: 'Do I need a credit card to start?', a: 'No. Basic starts without a card. You only add billing details when you move to Pro.' },
  { q: 'Can I keep my current telephony carrier and AI models?', a: 'Yes. Lume talks to carriers, voice platforms and model providers through adapters. Connect Twilio, Telnyx, Vonage, Vapi, LiveKit or Azure, and Claude, OpenAI, Google AI or a local Ollama model, then switch later without retraining your team.' },
  { q: 'What does white label mean here?', a: 'On Enterprise, your clients see your name, logo and domain. You run each client in its own workspace, and Lume stays behind the curtain.' },
  { q: 'How is one client\'s data kept from another?', a: 'Every workspace is isolated in the database itself with row-level security, on top of role and plan checks the server runs on every request. Integration secrets are encrypted at rest.' }
];
</script>

<template>
  <div class="lp">
    <header class="lp-nav">
      <a href="/" class="lp-brand" aria-label="Lume home" @click="go($event, '/')"><BrandLogo /></a>
      <nav class="lp-links" :class="{ open: menuOpen }" aria-label="Home page">
        <a href="#features" @click="menuOpen = false">Features</a>
        <a href="#agnostic" @click="menuOpen = false">Integrations</a>
        <a href="#white-label" @click="menuOpen = false">White label</a>
        <a href="#pricing" @click="menuOpen = false">Pricing</a>
        <a href="#faq" @click="menuOpen = false">FAQ</a>
        <a class="lp-mobile-only" href="/login" @click="go($event, '/login')">Sign in</a>
      </nav>
      <div class="lp-actions">
        <ThemeToggle />
        <a class="lp-signin" href="/login" @click="go($event, '/login')">Sign in</a>
        <a class="lp-btn lp-btn-primary" href="/signup?plan=basic" @click="go($event, '/signup?plan=basic')">Start free</a>
        <button type="button" class="lp-burger" :aria-expanded="menuOpen" aria-label="Menu" @click="menuOpen = !menuOpen"><Icon :name="menuOpen ? 'close' : 'menu'" /></button>
      </div>
    </header>

    <main id="main" tabindex="-1">
      <section class="lp-hero" aria-labelledby="hero-title">
        <div class="lp-hero-copy">
          <p class="lp-eyebrow"><span class="lp-dot" aria-hidden="true" />Contact center ERP · vendor-agnostic · white label</p>
          <h1 id="hero-title">Run every client floor from one platform with <em>your</em> name on it.</h1>
          <p class="lp-lede">Lume brings calls, chat, campaigns, AI agents, quality, CRM, HR and incentives into one multi-tenant workspace. Bring any carrier and any model. Put your brand on top.</p>
          <div class="lp-cta-row">
            <a class="lp-btn lp-btn-signal lp-btn-lg" href="/signup?plan=basic" @click="go($event, '/signup?plan=basic')">Start 14-day free trial <Icon name="arrow" /></a>
            <a class="lp-btn lp-btn-ghost lp-btn-lg" href="/login" @click="go($event, '/login')">Explore the live demo</a>
          </div>
          <p class="lp-fine">No credit card · Cancel anytime · Your data stays in your workspace</p>
        </div>

        <figure class="lp-floor" aria-label="Illustration: a live contact center floor in Lume">
          <div class="lp-floor-bar">
            <span class="lp-chip">Northstar · Collections</span>
            <span class="lp-live"><i aria-hidden="true" />Live</span>
          </div>
          <div class="lp-kpis">
            <div><b>42</b><span>On calls</span></div>
            <div><b>0:18</b><span>Avg. wait</span></div>
            <div><b>94%</b><span>CSAT</span></div>
            <div><b>7</b><span>AI agents</span></div>
          </div>
          <ul class="lp-calls">
            <li><span class="lp-av tone-0">MA</span><div><strong>Maya A.</strong><small>Outbound · Renewals</small></div><span class="lp-wave" aria-hidden="true"><i /><i /><i /><i /><i /></span><time>04:12</time></li>
            <li><span class="lp-av lp-av-ai">AI</span><div><strong>Olivia</strong><small>Voice agent · Gatekeeper</small></div><span class="lp-wave" aria-hidden="true"><i /><i /><i /><i /><i /></span><time>01:37</time></li>
            <li><span class="lp-av tone-2">JR</span><div><strong>Jon R.</strong><small>Inbound · Priority care</small></div><span class="lp-tag">Wrap-up</span><time>00:22</time></li>
            <li><span class="lp-av tone-3">SK</span><div><strong>Sana K.</strong><small>Chat · Billing</small></div><span class="lp-tag lp-tag-pine">Resolved</span><time>06:05</time></li>
          </ul>
          <div class="lp-ask">
            <Icon name="command" />
            <span>Which campaigns are behind on contact rate today?</span>
          </div>
          <figcaption class="lp-sr">Example data, for illustration.</figcaption>
        </figure>
      </section>

      <section class="lp-strip" aria-labelledby="strip-title">
        <p id="strip-title">Works with the stack you already have</p>
        <ul>
          <li v-for="name in providers" :key="name">{{ name }}</li>
        </ul>
      </section>

      <section id="features" class="lp-section" aria-labelledby="features-title">
        <div class="lp-head">
          <p class="lp-kicker">The whole operation</p>
          <h2 id="features-title">Not another dialer. The system your contact center runs on.</h2>
          <p>Front of house and back office share one record of every customer, call, agent and payout.</p>
        </div>
        <ul class="lp-bento">
          <li v-for="item in features" :key="item.title" :class="{ wide: item.wide }">
            <span class="lp-ico"><Icon :name="item.icon" /></span>
            <h3>{{ item.title }}</h3>
            <p>{{ item.text }}</p>
          </li>
        </ul>
      </section>

      <section id="agnostic" class="lp-section lp-dark" aria-labelledby="agnostic-title">
        <div class="lp-split">
          <div class="lp-head lp-head-left">
            <p class="lp-kicker">Vendor-agnostic by design</p>
            <h2 id="agnostic-title">Swap carriers and models. Keep your floor.</h2>
            <p>Every provider sits behind an adapter. Agents are described once in a provider-neutral voice profile, so changing from one voice platform or LLM to another is a settings change, not a migration.</p>
            <ul class="lp-checks">
              <li><Icon name="check" />Bring your own keys, encrypted per workspace</li>
              <li><Icon name="check" />Run a local model when data must not leave</li>
              <li><Icon name="check" />Mix providers per campaign and per agent</li>
            </ul>
          </div>
          <div class="lp-adapters" aria-hidden="true">
            <div class="lp-col">
              <span>Telephony</span><b>Twilio</b><b>Telnyx</b><b>Vonage</b><b>Azure ACS</b>
            </div>
            <div class="lp-core">
              <BrandLogo on-dark />
              <small>One floor · one profile</small>
            </div>
            <div class="lp-col">
              <span>Voice &amp; AI</span><b>LiveKit</b><b>Vapi</b><b>Claude</b><b>OpenAI</b>
            </div>
          </div>
        </div>
      </section>

      <section id="white-label" class="lp-section" aria-labelledby="wl-title">
        <div class="lp-head">
          <p class="lp-kicker">Built for BPOs and resellers</p>
          <h2 id="wl-title">Your brand in front. Every client behind its own wall.</h2>
        </div>
        <div class="lp-trio">
          <article>
            <b>01</b>
            <h3>White label</h3>
            <p>Your logo, colours and domain on every screen your clients and agents see.</p>
          </article>
          <article>
            <b>02</b>
            <h3>A workspace per client</h3>
            <p>Each client floor has its own queues, roles, plan and data. One agent can work several floors without anything leaking between them.</p>
          </article>
          <article>
            <b>03</b>
            <h3>Plans you control</h3>
            <p>Turn modules on per client. Plans are enforced on the server, so a downgrade takes effect on the very next request.</p>
          </article>
        </div>
        <ul class="lp-security">
          <li><Icon name="lock" /><span><strong>Row-level isolation</strong>PostgreSQL row security on every tenant table</span></li>
          <li><Icon name="members" /><span><strong>Six roles</strong>Admin, manager, supervisor, quality, agent, viewer</span></li>
          <li><Icon name="history" /><span><strong>Audit trail</strong>Denials, field changes and AI runs are logged</span></li>
          <li><Icon name="settings" /><span><strong>Encrypted secrets</strong>AES-256-GCM for every integration key</span></li>
        </ul>
      </section>

      <section id="pricing" class="lp-section lp-pricing" aria-labelledby="pricing-title">
        <div class="lp-head">
          <p class="lp-kicker">Pricing</p>
          <h2 id="pricing-title">Start free. Grow when your floor does.</h2>
          <div class="lp-billing" role="group" aria-label="Billing period">
            <button type="button" :aria-pressed="!annual" @click="annual = false">Monthly</button>
            <button type="button" :aria-pressed="annual" @click="annual = true">Annual <small>save 17%</small></button>
          </div>
        </div>
        <ul class="lp-plans">
          <li v-for="plan in plans" :key="plan.key" :class="{ featured: plan.featured }">
            <p v-if="plan.featured" class="lp-badge">Most popular</p>
            <h3>{{ plan.name }}</h3>
            <p class="lp-tagline">{{ plan.tagline }}</p>
            <p class="lp-price"><b>{{ annual ? plan.price.annual : plan.price.monthly }}</b><span>{{ plan.price.unit }}</span></p>
            <a class="lp-btn lp-btn-block" :class="plan.featured ? 'lp-btn-signal' : 'lp-btn-primary'" :href="`/signup?plan=${plan.key}`" @click="go($event, `/signup?plan=${plan.key}`)">{{ plan.cta }}</a>
            <p class="lp-intro">{{ plan.intro }}</p>
            <ul>
              <li v-for="feature in plan.features" :key="feature"><Icon name="check" />{{ feature }}</li>
            </ul>
          </li>
        </ul>
        <p class="lp-note">Prices in USD, excluding tax and carrier usage. Call minutes and AI usage are billed by the providers you connect.</p>
      </section>

      <section id="faq" class="lp-section lp-faq" aria-labelledby="faq-title">
        <div class="lp-head lp-head-left">
          <p class="lp-kicker">Questions</p>
          <h2 id="faq-title">Good to know</h2>
        </div>
        <div class="lp-qa">
          <details v-for="item in faqs" :key="item.q">
            <summary>{{ item.q }}<Icon name="plus" /></summary>
            <p>{{ item.a }}</p>
          </details>
        </div>
      </section>

      <section class="lp-final" aria-labelledby="final-title">
        <h2 id="final-title">Your next floor can be live today.</h2>
        <p>Start on Basic for 14 days. Bring your team, your carrier and your brand.</p>
        <div class="lp-cta-row">
          <a class="lp-btn lp-btn-signal lp-btn-lg" href="/signup?plan=basic" @click="go($event, '/signup?plan=basic')">Start free trial <Icon name="arrow" /></a>
          <a class="lp-btn lp-btn-ghost-dark lp-btn-lg" href="/signup?plan=enterprise" @click="go($event, '/signup?plan=enterprise')">Talk to sales</a>
        </div>
      </section>
    </main>

    <footer class="lp-foot">
      <BrandLogo />
      <p>The vendor-agnostic, white-label contact center platform.</p>
      <nav aria-label="Footer">
        <a href="#features">Features</a>
        <a href="#pricing">Pricing</a>
        <a href="/login" @click="go($event, '/login')">Sign in</a>
      </nav>
      <small>© {{ new Date().getFullYear() }} Lume. Demo data is synthetic.</small>
    </footer>
  </div>
</template>
