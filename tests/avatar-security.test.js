import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.indexOf('function avatarEl(');
const end = html.indexOf('\nfunction statusBadge(', start);
const avatarFunction = html.slice(start, end);

function renderAvatar(user) {
  const context = {
    URL,
    window: { location: { origin: 'https://picbattle.example' } },
    escapeHtml(value) {
      return String(value ?? '').replace(/[&<>"']/g, char => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      }[char]));
    },
  };
  vm.runInNewContext(avatarFunction, context);
  return context.avatarEl(user);
}

test('public avatars cannot load third-party tracking URLs', () => {
  const markup = renderAvatar({
    username: 'creator',
    avatarUrl: 'https://tracker.example/pixel',
  });

  assert.doesNotMatch(markup, /tracker\.example/);
  assert.match(markup, /<div/);
});

test('avatar URLs cannot break out of the image src attribute', () => {
  const markup = renderAvatar({
    displayName: '" onerror="alert(1)',
    avatarUrl: '/avatar.png" onerror="alert(1)',
  });

  assert.match(markup, /<img src="https:\/\/picbattle\.example\/avatar\.png/);
  assert.doesNotMatch(markup, /src="[^"]*" onerror="/);
  assert.match(markup, /alt="&quot; onerror=&quot;alert\(1\)"/);
});
