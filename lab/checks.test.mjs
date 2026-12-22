import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const checks = JSON.parse(read('./checks.json'));
const places = new Set(['emulator', 'phone', 'person']);
const needs = new Set([
  'messenger', 'accessibility', 'notification_access', 'calendar', 'dnd_access',
  'clock_app', 'mcp_server', 'web', 'lockscreen', 'overnight', 'camera', 'pc',
  'tv', 'cast', 'bluetooth', 'real_whatsapp', 'telegram', 'voice', 'eyes', 'sim_card',
]);

test('open items match the backlog in section order', () => {
  const expected = [];
  let section;
  for (const line of read('../docs/TESTS-NEEDED.md').split(/\r?\n/)) {
    const heading = line.match(/^#{2,3}\s+(.+)$/);
    if (heading) section = heading[1].trim();
    if (/^\s*- \[ \]\s/.test(line)) expected.push(section);
  }
  assert.equal(checks.length, expected.length);
  assert.deepEqual(checks.map(check => check.section), expected);
});

test('IDs are unique and numbered within distinct section slugs', () => {
  const ids = new Set();
  const slugs = new Map();
  const counts = new Map();
  for (const { id, section } of checks) {
    assert.match(id, /^[a-z0-9]+(?:-[a-z0-9]+)*-\d{2}$/);
    assert.ok(!ids.has(id), id);
    ids.add(id);
    const slug = id.slice(0, -3);
    assert.ok(slug.length <= 24, id);
    if (!slugs.has(section)) slugs.set(section, slug);
    assert.equal(slug, slugs.get(section), id);
    const number = (counts.get(section) ?? 0) + 1;
    counts.set(section, number);
    assert.equal(id.slice(-2), String(number).padStart(2, '0'), id);
  }
  assert.equal(new Set(slugs.values()).size, slugs.size);
});

test('classification, prerequisites and text limits', () => {
  for (const check of checks) {
    const { id, title, where, why } = check;
    assert.ok(places.has(where), id);
    assert.ok(Array.isArray(check.needs), id);
    for (const need of check.needs) assert.ok(needs.has(need), id);
    assert.ok(typeof title === 'string' && title.trim() && title.length <= 80, id);
    assert.ok(typeof why === 'string' && why.trim() && why.length <= 100, id);
  }
});
