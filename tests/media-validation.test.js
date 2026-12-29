import test from 'node:test';
import assert from 'node:assert/strict';
import { FIRESTORE_MEDIA_LIMITS, isValidPostMedia } from '../src/media-validation.js';

test('accepts compressed JPEGs within the Firestore limit', () => {
  assert.equal(isValidPostMedia('data:image/jpeg;base64,AA==', 'image'), true);
});

test('accepts short MP4 and WebM data URLs within the smaller video limit', () => {
  assert.equal(isValidPostMedia('data:video/mp4;base64,AA==', 'video'), true);
  assert.equal(isValidPostMedia('data:video/webm;base64,AA==', 'video'), true);
});

test('rejects unsupported MIME types and media exceeding their data URL limits', () => {
  assert.equal(isValidPostMedia('data:image/png;base64,AA==', 'image'), false);
  assert.equal(isValidPostMedia('data:video/quicktime;base64,AA==', 'video'), false);
  assert.equal(isValidPostMedia(`data:image/jpeg;base64,${'A'.repeat(FIRESTORE_MEDIA_LIMITS.imageDataUrl)}`, 'image'), false);
  assert.equal(isValidPostMedia(`data:video/mp4;base64,${'A'.repeat(FIRESTORE_MEDIA_LIMITS.videoDataUrl)}`, 'video'), false);
});
