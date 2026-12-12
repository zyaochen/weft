#!/usr/bin/env node
// The shared-prefix comparison behind the pre-send hint: how many leading
// rows of the next request read the same as one that already left, and
// where the two part. sharedPrefix is pure; it is bundled for node the same
// way scripts/test-json-canvas.mjs bundles the canvas export.
//
// Run: node scripts/test-shared-prefix.mjs
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(join(tmpdir(), 'weft-shared-prefix-'));
const bundle = join(tmp, 'shared-prefix.mjs');
execFileSync(join(ROOT, 'node_modules/.bin/esbuild'), [
  join(ROOT, 'src/lib/shared-prefix.ts'), '--bundle', '--format=esm', '--platform=node', `--outfile=${bundle}`,
], { stdio: ['ignore', 'ignore', 'pipe'] });
const { sharedPrefix, sameModel } = await import(pathToFileURL(bundle).href);

let failures = 0;
function test(name, fn) {
  try { fn(); console.log(`  ok   ${name}`); }
  catch (e) { failures++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}

const row = (kind, content, extra = {}) => ({ kind, role: kind === 'answer' ? 'assistant' : kind === 'addition' || kind === 'role' ? 'system' : 'user', content, tokens: content.length, ...extra });
const sys = row('addition', 'Current date: 2026-01-02.');
const q1 = row('question', 'first question');
const a1 = row('answer', 'first answer');

test('a follow-up carries the whole earlier request at its front: its question is the same text in a new place', () => {
  const before = [sys, q1, a1, row('ask', 'second question')];
  const next = [sys, q1, a1, row('question', 'second question'), row('answer', 'second answer'), row('ask', 'third question')];
  assert.deepEqual(sharedPrefix(before, next), { rows: 4, tokens: before.reduce((n, r) => n + r.tokens, 0) });
});

test('a block that sat before the earlier question is where the two part, named as each request has it', () => {
  const mem = row('memory', '[Memory]\n- short answers');
  const before = [sys, q1, a1, mem, row('ask', 'second question')];
  const next = [sys, q1, a1, row('question', 'second question'), row('answer', 'second answer'), mem, row('ask', 'third question')];
  assert.deepEqual(sharedPrefix(before, next), { rows: 3, tokens: sys.tokens + q1.tokens + a1.tokens, partsAt: { before: 'memory', now: 'question' } });
});

test('an upstream answer edited since: the rows before it still count, the row itself parts as the same kind', () => {
  const before = [sys, q1, a1, row('ask', 'second question')];
  const next = [sys, q1, row('answer', 'first answer, revised'), row('question', 'second question'), row('ask', 'third question')];
  assert.deepEqual(sharedPrefix(before, next), { rows: 2, tokens: sys.tokens + q1.tokens, partsAt: { before: 'answer', now: 'answer' } });
});

test('a new date in the first row leaves nothing shared', () => {
  const before = [sys, q1, row('ask', 'second question')];
  const next = [row('addition', 'Current date: 2026-01-03.'), q1, row('question', 'second question'), row('ask', 'third question')];
  assert.deepEqual(sharedPrefix(before, next), { rows: 0, tokens: 0, partsAt: { before: 'addition', now: 'addition' } });
});

test('the same text under another role is not the same row', () => {
  const before = [sys, row('question', 'echo')];
  const next = [sys, { ...row('answer', 'echo') }, row('ask', 'next')];
  assert.equal(sharedPrefix(before, next).rows, 1);
});

test('a row decided at send time ends the comparison: it cannot be known to be the same', () => {
  const recall = row('recall', '[Recall]\n- an earlier note');
  const before = [sys, recall, row('ask', 'second question')];
  const next = [sys, { kind: 'recall', role: 'user', content: '', tokens: 0, pending: true }, row('ask', 'third question')];
  assert.deepEqual(sharedPrefix(before, next), { rows: 1, tokens: sys.tokens, partsAt: { before: 'recall', now: 'recall' } });
});

test('tokens are counted on the next request, the one about to be sent', () => {
  const before = [{ ...sys, tokens: 999 }, row('ask', 'x')];
  const next = [sys, row('ask', 'y')];
  assert.equal(sharedPrefix(before, next).tokens, sys.tokens);
});

test('nothing sent before, nothing shared', () => {
  assert.deepEqual(sharedPrefix([], [sys, row('ask', 'first')]), { rows: 0, tokens: 0 });
});

test('models are compared only when both are named', () => {
  assert.equal(sameModel('m-1', 'm-1'), true);
  assert.equal(sameModel('m-1', 'm-2'), false);
  assert.equal(sameModel('', 'm-2'), true);
  assert.equal(sameModel('m-1', undefined), true);
});

rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} failing` : '\nall passed');
process.exit(failures ? 1 : 0);
