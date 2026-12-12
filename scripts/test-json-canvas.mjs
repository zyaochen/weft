#!/usr/bin/env node
// The .canvas export (JSON Canvas 1.0): what each kind of node becomes, where
// it sits, how wires attach, and that nothing in the file points at a node
// the file does not hold. buildJsonCanvas is pure; it is bundled for node the
// same way scripts/test-layout.mjs bundles the layout.
//
// Run: node scripts/test-json-canvas.mjs
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(join(tmpdir(), 'weft-json-canvas-'));
const bundle = join(tmp, 'json-canvas.mjs');
execFileSync(join(ROOT, 'node_modules/.bin/esbuild'), [
  join(ROOT, 'src/lib/json-canvas.ts'), '--bundle', '--format=esm', '--platform=node', `--outfile=${bundle}`,
], { stdio: ['ignore', 'ignore', 'pipe'] });
const { buildJsonCanvas } = await import(pathToFileURL(bundle).href);

let failures = 0;
function test(name, fn) {
  try { fn(); console.log(`  ok   ${name}`); }
  catch (e) { failures++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}

const node = (id, x, y, data, extra = {}) => ({ id, type: 'thought', position: { x, y }, data: { question: '', response: '', ...data }, ...extra });
const edge = (id, source, target, extra = {}) => ({ id, source, target, sourceHandle: 'continue', targetHandle: 'top', ...extra });

const nodes = [
  node('q1', 10.4, 20.6, { question: 'Why is the build slow?\nSince Tuesday.', response: 'Two causes.\n\n- cold cache\n- one large chunk', attachments: [{ name: 'trace.json' }] }, { measured: { width: 600.2, height: 311.7 } }),
  node('q2', 10, 420, { question: 'And the cache?', response: '' }),
  node('note', 700, 20, { stepKind: 'note', question: '# Budget\n\nKeep the entry under 1 MB.' }),
  node('link', 700, 300, { stepKind: 'link', linkUrl: 'https://example.com/a?b=1', linkTitle: 'Example', question: 'clipped text' }),
  node('dead-link', 700, 600, { stepKind: 'link', linkTitle: '⚠ fetch failed', question: '' }),
  node('inner', 0, 0, { stepKind: 'frame', question: 'Causes', frameColor: 'amber' }, { width: 700, height: 400 }),
  node('outer', -50, -50, { stepKind: 'frame', question: '' }, { width: 1500, height: 900 }),
];
const edges = [
  edge('e1', 'q1', 'q2'),
  edge('e2', 'q1', 'note', { sourceHandle: 'branch', targetHandle: 'left' }),
  edge('e3', 'link', 'q2', { data: { isCrossLink: true } }),
  edge('gone', 'q1', 'deleted-node'),
];
const built = buildJsonCanvas(nodes, edges);
const by = Object.fromEntries(built.nodes.map((n) => [n.id, n]));

test('every node keeps its place and size, in whole pixels', () => {
  assert.deepEqual([by.q1.x, by.q1.y, by.q1.width, by.q1.height], [10, 21, 600, 312]);
  // not measured yet: the card's default footprint
  assert.deepEqual([by.q2.width, by.q2.height], [520, 220]);
  assert.deepEqual([by.inner.x, by.inner.y, by.inner.width, by.inner.height], [0, 0, 700, 400]);
  for (const n of built.nodes) for (const k of ['x', 'y', 'width', 'height']) assert.ok(Number.isInteger(n[k]), `${n.id}.${k}`);
  assert.equal(new Set(built.nodes.map((n) => n.id)).size, nodes.length);
});

test('an asked node is a text card with the question quoted above the answer', () => {
  assert.equal(by.q1.type, 'text');
  assert.equal(by.q1.text, '> Attachments: trace.json\n\n> Why is the build slow?\n> Since Tuesday.\n\nTwo causes.\n\n- cold cache\n- one large chunk');
  assert.equal(by.q2.text, '> And the cache?');
  assert.equal(by.note.text, '# Budget\n\nKeep the entry under 1 MB.');
  // the attachments line is the caller's wording
  const zh = buildJsonCanvas(nodes, edges, '附件：').nodes.find((n) => n.id === 'q1');
  assert.ok(zh.text.startsWith('> 附件： trace.json\n\n'));
});

test('a link material is a link card; one without a URL stays text', () => {
  assert.equal(by.link.type, 'link');
  assert.equal(by.link.url, 'https://example.com/a?b=1');
  assert.equal(by.link.text, undefined);
  assert.equal(by['dead-link'].type, 'text');
  assert.equal(by['dead-link'].text, '⚠ fetch failed');
});

test('frames are groups, listed under what they hold, larger first', () => {
  assert.deepEqual(built.nodes.slice(0, 2).map((n) => [n.id, n.type]), [['outer', 'group'], ['inner', 'group']]);
  assert.ok(built.nodes.slice(2).every((n) => n.type !== 'group'));
  const [outer, inner] = built.nodes;
  assert.equal(inner.label, 'Causes');
  assert.equal(inner.color, '3');
  // an untitled, default-coloured frame says neither
  assert.equal('label' in outer, false);
  assert.equal('color' in outer, false);
});

test('wires leave and arrive on the sides they do on the canvas; a wire to a missing node is left out', () => {
  assert.deepEqual(built.edges, [
    { id: 'e1', fromNode: 'q1', fromSide: 'bottom', toNode: 'q2', toSide: 'top', toEnd: 'arrow' },
    { id: 'e2', fromNode: 'q1', fromSide: 'right', toNode: 'note', toSide: 'left', toEnd: 'arrow' },
    { id: 'e3', fromNode: 'link', fromSide: 'bottom', toNode: 'q2', toSide: 'top', toEnd: 'arrow' },
  ]);
});

test('an empty canvas is an empty, valid file', () => {
  assert.deepEqual(buildJsonCanvas([], []), { nodes: [], edges: [] });
});

rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} failing` : '\nall passed');
process.exit(failures ? 1 : 0);
