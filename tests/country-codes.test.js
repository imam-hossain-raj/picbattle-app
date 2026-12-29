import test from 'node:test';
import assert from 'node:assert/strict';
import countries from '../src/country-codes.json' with { type: 'json' };

test('bundles unique international calling codes and Bangladesh as the default country', () => {
  assert.equal(countries.length, 249);
  assert.equal(new Set(countries.map(country => country.code)).size, countries.length);
  assert.deepEqual(countries.find(country => country.code === 'BD'), {
    code: 'BD',
    name: 'Bangladesh',
    dialCode: '+880',
    flag: '🇧🇩',
  });
});
