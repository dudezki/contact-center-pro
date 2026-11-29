import assert from 'node:assert/strict';
import test from 'node:test';
import { callingCode, formatE164, toE164 } from '../web/dialing.ts';

test('dialing: national, +international and IDD forms become E.164', () => {
  assert.equal(toE164('(555) 010-9999', '1'), '+15550109999');
  assert.equal(toE164('1 555 010 9999', '1'), '+15550109999');
  assert.equal(toE164('011 44 20 7946 0958', '1'), '+442079460958');
  assert.equal(toE164('0044 20 7946 0958', '63'), '+442079460958');
  assert.equal(toE164('+44 20 7946 0958', '63'), '+442079460958');
  assert.equal(toE164('0917 123 4567', '63'), '+639171234567');
  assert.equal(toE164('020 7946 0958', '44'), '+442079460958');
  assert.equal(toE164('12', '1'), null);
  assert.equal(toE164('call me', '1'), null);
  assert.equal(toE164('+0 123 4567', '1'), null);
  assert.equal(callingCode('+442079460958'), '44');
  assert.equal(callingCode('+639171234567'), '63');
  assert.equal(callingCode('+85212345678'), '852');
  assert.equal(callingCode('+15550109999'), '1');
  assert.equal(formatE164('+442079460958'), '+44 207 946 0958');
  assert.equal(formatE164('+15550109999'), '+1 555 010 9999');
});
