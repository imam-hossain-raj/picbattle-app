'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { hashIp, normalizeIp } = require('../security');

test('normalizes trusted IPv4 and IPv4-mapped IPv6 addresses', () => {
  assert.equal(normalizeIp(' 203.0.113.8 '), '203.0.113.8');
  assert.equal(normalizeIp('::ffff:203.0.113.8'), '203.0.113.8');
});

test('canonicalizes equivalent IPv6 forms before hashing', () => {
  assert.equal(normalizeIp('2001:0db8:0:0:0:0:0:1'), '2001:db8::1');
  assert.equal(hashIp('2001:0db8:0:0:0:0:0:1'), hashIp('2001:db8::1'));
});

test('rejects malformed or missing addresses', () => {
  assert.equal(normalizeIp('not-an-ip'), null);
  assert.equal(normalizeIp(undefined), null);
  assert.throws(() => hashIp('not-an-ip'), TypeError);
});

test('Firestore and Storage rules deny all direct client access', () => {
  const root = path.resolve(__dirname, '../..');
  const firestoreRules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  const storageRules = fs.readFileSync(path.join(root, 'storage.rules'), 'utf8');
  assert.match(firestoreRules, /allow read,\s*write:\s*if false;/);
  assert.match(storageRules, /allow read,\s*write:\s*if false;/);
});
