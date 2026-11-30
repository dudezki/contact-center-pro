// Sample call recordings for Quality review (docs/08-call-center-modules.md, "Quality review"). Each one is linked to
// one demo conversation by migration 025 (dashboard.call_recordings.asset_key). The transcripts were made from the
// audio with Whisper, speaker labels added by hand, and card numbers, CVV, phone numbers, email addresses and street
// numbers masked in the text, as customer details are elsewhere in the app. The audio itself is unchanged.
import orderTakingSales from './assets/calls/order-taking-sales.mp3';
import orderTakingSupport from './assets/calls/order-taking-support.mp3';

export type CallSampleKey = 'order_taking_sales' | 'order_taking_support';
type Line = { speaker: 'agent' | 'caller'; text: string; at: number };
export type CallSample = { title: string; recording: string; transcript: Line[] };

const agent = (at: number, text: string): Line => ({ speaker: 'agent', text, at });
const caller = (at: number, text: string): Line => ({ speaker: 'caller', text, at });

export const callSamples: Record<CallSampleKey, CallSample> = {
  order_taking_sales: {
    title: 'Sample call: phone order for spotlights',
    recording: orderTakingSales,
    transcript: [
      agent(0, 'Thank you for calling Delonix. This is Nina speaking. How can I help you today?'),
      caller(4, 'Hi, I’m just on your website and I noticed you’ve got a special on your 7-inch spotlights, and I wanted to place an order if they’re still available, please.'),
      agent(12, 'Sure, I’ll be happy to assist you. Can I start with your name, please?'),
      caller(15, 'Jeremy Morgan.'),
      agent(16, 'Thank you, Mr. Morgan. And did you want the invoice made out in your name or your company name?'),
      caller(21, 'My name is fine.'),
      agent(23, 'Okay, no problem. And can I get the delivery address, please?'),
      caller(26, 'It’s ••• Blue Ridge Crescent, Mona Vale 2106, New South Wales.'),
      agent(35, 'Thank you, Mr. Morgan. And do you have an email address I can send your receipt and online tracking to?'),
      caller(41, 'Yes, it’s j•••@•••.com.'),
      agent(46, 'Great. Now the 7-inch spotlights are available in 35-watt or 55-watt. Which one do you want?'),
      caller(54, 'The 55-watt ones, please.'),
      agent(56, 'Alright. And do you know what color temperature you want for the bulbs?'),
      caller(60, 'Yeah, I was thinking the 6000K ones. That’s the bluish color, right?'),
      agent(65, 'Yes. 6000K is bright white, which is a slight blue tinge.'),
      caller(69, 'Okay, sounds good.'),
      agent(71, 'Now for the postage, we have registered post or express post. Which one were you interested in?'),
      caller(77, 'How much is postage, please?'),
      agent(79, 'Sure. Registered post is $12.45 and delivery time is 3 to 5 business days. Or express post is $18.85 and delivery time is 1 to 2 days.'),
      caller(90, 'Okay, I’ll take the express post.'),
      agent(92, 'Great. So all I need now is your Visa or MasterCard details, please.'),
      caller(96, 'Okay, it’s a Visa card. And the number is ••••-••••-••••-1234.'),
      agent(107, 'And the expiry, please.'),
      caller(108, 'It is ••/••.'),
      agent(111, 'Thank you for that. And can you also grab the security number on the card? It’s the last three digits on the back of the card.'),
      caller(117, 'Uh, yeah, that would be •••.'),
      agent(122, 'Great. Let me just repeat those details to you. It’s a Visa card number ••••-••••-••••-1234, expiry ••/••, and CVV is •••.'),
      caller(137, 'Yep, all correct.'),
      agent(138, 'Great. Thank you, Mr. Morgan. So we have one pair of 7-inch spotlights in 55-watt, 6000K, going to Jeremy Morgan at ••• Blue Ridge Crescent, Mona Vale, 2106, New South Wales. And that will be shipped out today.'),
      caller(155, 'Perfect.'),
      agent(156, 'Once your order has been shipped, we’ll email your online tracking number. But you should receive your order before 12 o’clock tomorrow, Sydney time.'),
      caller(164, 'Great.'),
      agent(165, 'Is there anything else that I can help you with, Mr. Morgan?'),
      caller(168, 'No, that’s all fine. Thank you.'),
      agent(170, 'You’re welcome. And thank you very much for choosing Delonix, and enjoy the rest of your afternoon.'),
      caller(174, 'You too. Bye.'),
    ],
  },
  order_taking_support: {
    title: 'Sample call: flower order',
    recording: orderTakingSupport,
    transcript: [
      agent(0, 'Thank you for calling Martha’s Florist. How may I assist you?'),
      caller(3, 'Hello, I’d like to order flowers and I think you have what I’m looking for.'),
      agent(7, 'I’d be happy to take care of your order. May I have your name, please?'),
      caller(10, 'Randall Thomas.'),
      agent(12, 'Randall Thomas. Can you spell that for me?'),
      caller(15, 'Randall, R-A-N-D-A-L-L. Thomas, T-H-O-M-A-S.'),
      agent(22, 'Thank you for that information, Randall. May I have your home or office number, area code first?'),
      caller(27, 'Area code •••-•••-5088.'),
      agent(34, 'That’s •••-•••-5088. Do you have a fax number or email address?'),
      caller(41, 'My email is r•••@•••.com.'),
      agent(46, 'r•••@•••.com. May I have your shipping address?'),
      caller(52, '•••• Gladys Avenue, Beaumont, Texas. Zip code is •••••.'),
      agent(61, 'Gladys Avenue, Beaumont, Texas. Zip code •••••. Thank you for the information. What products were you interested in purchasing?'),
      caller(71, 'Red roses. Probably a dozen.'),
      agent(73, 'One dozen red roses. Do you want long stems?'),
      caller(76, 'Yeah, sure.'),
      agent(77, 'Alright. Randall, let me process your order. One moment, please.'),
      caller(81, 'Okay.'),
      agent(82, 'Randall, you’re ordering one dozen long-stem red roses. The total amount of your order is $40, and it will be shipped to your address within 24 hours.'),
      caller(93, 'How soon can you deliver my roses again?'),
      agent(96, 'Within 24 hours.'),
      caller(98, 'Okay. No problem.'),
      agent(99, 'Is there anything else I can help you with?'),
      caller(101, 'That’s all for now. Thanks.'),
      agent(103, 'No problem, Randall. Thank you for calling Martha’s Florist. Have a nice day.'),
    ],
  },
};
