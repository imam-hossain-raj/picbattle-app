import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePhoneNumber } from '../src/phone-number.js';

test('normalizes a Bangladesh local number using the default calling code', () => {
  assert.equal(normalizePhoneNumber('01712-345678', '+880'), '+8801712345678');
});

test('accepts a phone number entered with its international calling code', () => {
  assert.equal(normalizePhoneNumber('+1 (202) 555-0147', '+880'), '+12025550147');
});

test('rejects numbers outside the E.164 length and prefix limits', () => {
  assert.equal(normalizePhoneNumber('1234', '+880'), null);
  assert.equal(normalizePhoneNumber('1234567890123456', '+1'), null);
});
