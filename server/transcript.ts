// Simulated live transcripts for the demo call floor. There is no audio yet (voice is a later milestone), so a
// call's transcript is a scripted conversation picked from the call id, revealed line by line as talk time passes.
// The same call always shows the same lines at the same moments, so polling clients agree with each other.
import { createHash } from 'node:crypto';

type Line = ['caller' | 'agent', string];
const SECONDS_PER_LINE = 7;

const scripts: Line[][] = [
  [['agent', 'Thanks for calling, you’re speaking with {agent}. How can I help today?'],
    ['caller', 'Hi, I was charged twice for my last order and I’d like one of them refunded.'],
    ['agent', 'I’m sorry about that. Can you confirm the email address on the account?'],
    ['caller', 'Sure, it’s the one ending in 42 at the gmail domain.'],
    ['agent', 'Thank you. I can see two identical charges from Tuesday.'],
    ['caller', 'Yes, that’s them. I only placed one order.'],
    ['agent', 'I’ve started a refund for the duplicate. It usually shows in three to five business days.'],
    ['caller', 'Okay. Will I get an email confirming that?'],
    ['agent', 'You will, within the next hour. Is there anything else I can help with?'],
    ['caller', 'No, that’s everything. Thanks for sorting it out quickly.']],
  [['agent', 'Good afternoon, this is {agent}. What can I do for you?'],
    ['caller', 'My internet keeps dropping every evening around seven.'],
    ['agent', 'That’s frustrating. Is it every device, or just one?'],
    ['caller', 'Every device. The router lights go orange for a minute.'],
    ['agent', 'I’m running a line test now. Please stay on the line.'],
    ['agent', 'I can see signal drops on your line at peak times.'],
    ['caller', 'So it’s not my equipment?'],
    ['agent', 'It looks like a fault outside the house. I’d like to book a technician visit.'],
    ['caller', 'Tomorrow morning would work best for me.'],
    ['agent', 'I’ve booked tomorrow between eight and twelve. You’ll get a text when they’re on the way.']],
  [['agent', 'Hello, {agent} speaking. Am I talking to the account holder?'],
    ['caller', 'Yes. I want to cancel my subscription.'],
    ['agent', 'I can help with that. May I ask what’s prompting the change?'],
    ['caller', 'Honestly, the price went up and I don’t use it as much.'],
    ['agent', 'Understood. I can offer three months at half price if you’d like to stay.'],
    ['caller', 'Hmm. What happens after the three months?'],
    ['agent', 'It goes back to the standard price, and you can cancel any time before that.'],
    ['caller', 'Okay, I’ll take the discount for now.'],
    ['agent', 'Done. The new price starts on your next bill. I’ll send a summary by email.'],
    ['caller', 'Great, thanks.']],
  [['agent', 'Hi, this is {agent} calling about the quote you requested on our website.'],
    ['caller', 'Oh, right. I was looking at plans for a team of about twenty.'],
    ['agent', 'Perfect. Are most of them working from the office or remotely?'],
    ['caller', 'Mostly remote, maybe five in the office.'],
    ['agent', 'Then the Professional plan fits best. It includes the mobile app and call recording.'],
    ['caller', 'What does that come to per month?'],
    ['agent', 'For twenty seats it’s about eleven hundred a month, billed annually.'],
    ['caller', 'Can you send that in writing? I need to show my manager.'],
    ['agent', 'Absolutely. I’ll email the quote today and follow up on Thursday.'],
    ['caller', 'Thursday works. Thanks for calling.']],
];

export function transcript(callId: string, agent: string, answeredAt: Date | null, now = new Date()) {
  if (!answeredAt) return [];
  const digest = createHash('sha256').update(callId).digest();
  const script = scripts[digest[0]! % scripts.length]!;
  const elapsed = Math.max(0, (now.getTime() - answeredAt.getTime()) / 1000);
  const shown = Math.min(script.length, 1 + Math.floor(elapsed / SECONDS_PER_LINE));
  return script.slice(0, shown).map(([speaker, text], index) => ({
    speaker, text: text.replace('{agent}', agent),
    at: new Date(answeredAt.getTime() + index * SECONDS_PER_LINE * 1000).toISOString(),
  }));
}
