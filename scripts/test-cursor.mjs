#!/usr/bin/env node
// A Cursor agent transcript on the canvas and in the atlas. The file names nothing — no id, no cwd,
// no tool results — so everything here is read from where it sits: the file name is the session,
// the project folder is the workspace, a line number is an item id. A Task call becomes a branch
// child; the child's own transcript (subagents/<id>.jsonl) is adopted by its opening prompt, or by
// time when nobody asked for it by text. The atlas card is read from the head alone.
//
// Run: node scripts/test-cursor.mjs
import { build } from 'esbuild';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const dir = mkdtempSync(join(tmpdir(), 'td-cursor-'));
const entry = join(dir, 'entry.mjs');
writeFileSync(entry, `
  export { CursorSessionCollector, cursorOriginOf } from '${process.cwd()}/src/lib/adapters/cursor-session.ts';
  export { ClaudeSessionCollector } from '${process.cwd()}/src/lib/adapters/claude-code-session.ts';
  export { identityFromHead, scanSessions, groupByCwd } from '${process.cwd()}/src/lib/atlas/discover.ts';
`);
const out = join(dir, 'bundle.mjs');
await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent', define: { 'import.meta.env.DEV': 'false', 'import.meta.env': '{}' } });
const { CursorSessionCollector, cursorOriginOf, ClaudeSessionCollector, identityFromHead, scanSessions, groupByCwd } = await import(out);

const PARENT = '11111111-aaaa-4bbb-8ccc-000000000001';
const CHILD = '22222222-aaaa-4bbb-8ccc-000000000002';
const STRAY = '33333333-aaaa-4bbb-8ccc-000000000003';
const WS = '/work/demo_app';
const SLUG = 'work-demo-app';
const relOf = (id) => `${SLUG}/agent-transcripts/${id}/${id}.jsonl`;
const subRelOf = (id) => `${SLUG}/agent-transcripts/${PARENT}/subagents/${id}.jsonl`;

const ask = (stamp, q) => ({ role: 'user', message: { content: [{ type: 'text', text: `<timestamp>${stamp}</timestamp>\n<user_query>\n${q}\n</user_query>` }] } });
const say = (...blocks) => ({ role: 'assistant', message: { content: blocks } });
const text = (t) => ({ type: 'text', text: t });
const use = (name, input) => ({ type: 'tool_use', name, input });
const jsonl = (records) => records.map((r) => JSON.stringify(r)).join('\n') + '\n';

const CHILD_PROMPT = 'List every caller of retry() under src/ and report the file names.';
const parentRecords = [
  ask('Sunday, Sep 6, 2026, 10:00 AM (UTC+0)', '把重试改成指数退避'),
  say(text('先看现在怎么写的。'), use('Read', { path: `${WS}/src/api.ts` })),
  say(use('StrReplace', { path: `${WS}/src/api.ts`, old_string: 'x = retry(1)', new_string: 'x = backoff(1)' })),
  { type: 'turn_ended', status: 'completed' },
  { role: 'user', message: { content: [{ type: 'text', text: 'Your previous response was interrupted. Continue from where you left off.' }] } },
  say(text('改完了。'), use('Task', { subagent_type: 'explore', description: 'find callers', prompt: CHILD_PROMPT })),
  ask('Sunday, Sep 6, 2026, 10:10 AM (UTC+0)', '跑一下测试'),
  say(use('Shell', { command: 'npm test', working_directory: WS }), text('全过。')),
];
const childRecords = [
  { role: 'user', message: { content: [{ type: 'text', text: CHILD_PROMPT }] } },
  say(use('Grep', { pattern: 'retry\\(', path: `${WS}/src` }), text('两处：api.ts、queue.ts')),
];
const strayRecords = [
  ask('Sunday, Sep 6, 2026, 10:12 AM (UTC+0)', 'Summarise the test output.'),
  say(text('3 suites, all green.')),
];

const collect = (records, origin) => {
  const c = new CursorSessionCollector(origin);
  for (const line of jsonl(records).split('\n')) c.feedLine(line);
  return c;
};

// ── the origin is read off the path ──
assert.deepEqual(cursorOriginOf(relOf(PARENT)), { sessionId: PARENT, projectSlug: SLUG });
assert.deepEqual(cursorOriginOf(subRelOf(CHILD)), { sessionId: CHILD, projectSlug: SLUG, subagent: true, parentSessionId: PARENT });

// ── a transcript → turns: wrappers stripped, an interruption rides its turn, ids are line numbers ──
const conv = collect(parentRecords, { ...cursorOriginOf(relOf(PARENT)), cwd: WS }).toConversation();
assert.ok(conv, 'a bare-message file reads as a conversation');
assert.equal(conv.source, 'cursor'); assert.equal(conv.sessionId, PARENT); assert.equal(conv.messageCount, 2);
assert.equal(conv.title, '把重试改成指数退避');
const g = conv.build();
const turns = g.nodes.filter((n) => n.data.importSource && !n.data.importSource.subagent);
const kids = g.nodes.filter((n) => n.data.importSource?.subagent);
assert.equal(turns.length, 2, 'two questions, two turns — the interruption opened none');
assert.deepEqual(turns.map((t) => t.data.question), ['把重试改成指数退避', '跑一下测试'], 'no <user_query> / <timestamp> wrapper survives');
assert.equal(turns[0].data.response, '先看现在怎么写的。\n\n改完了。');
assert.ok(turns.every((t) => t.data.importSource.runner === 'cursor' && t.data.importSource.sessionId === PARENT && t.data.importSource.cwd === WS));
assert.equal(turns[0].data.importSource.itemIds[0], `${PARENT}-L1`, 'the turn answers to the line that asked');
assert.equal(turns[1].data.importSource.itemIds[0], `${PARENT}-L7`);
assert.ok(turns.flatMap((t) => t.data.importSource.itemIds).every((id) => /^[A-Za-z0-9_-]+$/.test(id)), 'item ids fit a deep link');
const body = (n) => JSON.stringify(n.data.attachments ?? []);
assert.ok(body(turns[0]).includes('--- old') && body(turns[0]).includes('x = backoff(1)'), 'the edit carries its diff');
assert.ok(body(turns[1]).includes('npm test'), 'the shell call carries its command');
assert.ok(!body(turns[0]).includes('[result]') && !body(turns[1]).includes('[result]'), 'no result was recorded, so none is shown');
assert.ok(g.edges.some((e) => e.source === turns[0].id && e.target === turns[1].id && !e.data?.isBranchFromSelection), 'the chain is intact');
console.log('cursor: transcript → 2 turns, wrappers stripped, line-number ids, calls without results');

// ── a Task call is a branch child, before any child file is read ──
assert.equal(kids.length, 1);
assert.equal(kids[0].data.question, '[explore] find callers');
assert.equal(kids[0].data.response, '', 'the parent recorded no answer for it');
assert.deepEqual(kids[0].data.importSource.itemIds, [`${PARENT}-L6-t1`]);
assert.equal(kids[0].data.importSource.subagent.of, `${PARENT}-L1`);
assert.ok(kids[0].position.x > turns[0].position.x && turns[1].position.x === turns[0].position.x, 'the child sits beside; the next turn keeps the column');

// ── the child's own transcript: paired by its opening prompt; a stray one by time ──
const child = collect(childRecords, cursorOriginOf(subRelOf(CHILD))).toSubagentSession();
assert.ok(child && child.runner === 'cursor' && child.sessionId === CHILD && child.firstQuestion === CHILD_PROMPT);
assert.equal(collect(childRecords, cursorOriginOf(relOf(CHILD))).toSubagentSession(), null, 'a top-level transcript is nobody\'s subagent');
const stray = collect(strayRecords, cursorOriginOf(subRelOf(STRAY))).toSubagentSession();
assert.equal(stray?.at, '2026-09-06T10:12:00.000Z', 'the client stamp is the only clock');
const conv2 = collect(parentRecords, { ...cursorOriginOf(relOf(PARENT)), cwd: WS }).toConversation();
conv2.adopt([child, stray]);
const g2 = conv2.build();
const turns2 = g2.nodes.filter((n) => n.data.importSource && !n.data.importSource.subagent);
const kids2 = g2.nodes.filter((n) => n.data.importSource?.subagent);
assert.equal(turns2.length, 2); assert.equal(kids2.length, 2);
const asked = kids2.find((k) => k.data.importSource.itemIds.includes(CHILD));
assert.deepEqual(asked.data.importSource.itemIds, [`${PARENT}-L6-t1`, CHILD], 'call id first, the child session once adopted');
assert.equal(asked.data.response, '两处：api.ts、queue.ts', 'the child\'s last answer fills the empty result');
assert.ok(body(asked).includes('retry'), 'the child carries its own tool footprint');
assert.equal(asked.data.importSource.subagent.of, `${PARENT}-L1`);
const unasked = kids2.find((k) => k.data.importSource.itemIds.includes(STRAY));
assert.equal(unasked.data.importSource.subagent.of, `${PARENT}-L7`, 'paired with the last turn that started before it');
assert.equal(unasked.data.response, '3 suites, all green.');
console.log('cursor: Task call → child; subagent transcripts adopted by prompt, else by time');

// ── strict detection: another runner's file is not a Cursor transcript, and the reverse ──
const foreign = new CursorSessionCollector(cursorOriginOf(relOf(PARENT)));
foreign.feedLine(JSON.stringify({ type: 'user', uuid: 'u1', parentUuid: null, sessionId: 'cc-1', cwd: '/w', message: { role: 'user', content: 'hi' } }));
foreign.feedLine(JSON.stringify(say(text('late'))));
assert.equal(foreign.toConversation(), null, 'the first record decides');
const cc = new ClaudeSessionCollector();
for (const line of jsonl(parentRecords).split('\n')) cc.feedLine(line);
assert.equal(cc.toConversation(), null, 'the claude-code reader does not claim it');
const anon = collect(parentRecords).toConversation();
assert.match(anon.sessionId, /^cursor-[a-z0-9]+$/, 'a pasted transcript without a file name still gets a stable id');
assert.equal(anon.sessionId, collect(parentRecords).toConversation().sessionId);

// ── atlas: identity from the head, cards from the scan, the folder answers "where" ──
assert.equal(identityFromHead(jsonl(parentRecords), relOf(PARENT)), PARENT);
assert.equal(identityFromHead(jsonl(childRecords), subRelOf(CHILD)), CHILD, 'a subagent file answers to its own name');
assert.equal(identityFromHead(jsonl(parentRecords)), null, 'without a path there is nothing to call it');
assert.equal(identityFromHead(JSON.stringify({ type: 'user', sessionId: 'cc-1', message: { role: 'user', content: 'hi' } }), relOf(PARENT)), 'cc-1', 'a claude-code head keeps its own id wherever it sits');

const GONE = 'old-gone-app';
const goneRel = `${GONE}/agent-transcripts/${STRAY}/${STRAY}.jsonl`;
const quietRel = `quiet/agent-transcripts/${CHILD}/${CHILD}.jsonl`;
const store = {
  [relOf(PARENT)]: jsonl(parentRecords),
  [subRelOf(CHILD)]: jsonl(childRecords),
  [`${SLUG}/.workspace-trusted`]: JSON.stringify({ trustedAt: '2026-09-06T09:00:00.000Z', workspacePath: WS }),
  // no trust file: a tool-named path that encodes to the folder name stands in
  [goneRel]: jsonl([ask('Sunday, Sep 6, 2026, 11:00 AM (UTC+0)', 'where is main'), say(use('Read', { path: '/old/gone_app/src/main.ts' }))]),
  // nothing to go on: unfiled, never guessed
  [quietRel]: jsonl([ask('Sunday, Sep 6, 2026, 11:30 AM (UTC+0)', 'just a question'), say(text('just an answer'))]),
};
const listed = [relOf(PARENT), subRelOf(CHILD), goneRel, quietRel];
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
globalThis.window = { desktopSessions: {
  roots: async () => [{ key: 'cursor-projects', exists: true }],
  list: async () => listed.map((rel, i) => ({ rel, mtime: 1000 - i, size: store[rel].length })),
  head: async (_root, rel, bytes) => { if (!(rel in store)) throw new Error('ENOENT'); return store[rel].slice(0, bytes); },
} };
const cards = await scanSessions();
assert.equal(cards.length, 4, 'every transcript lists');
assert.ok(cards.every((c) => c.runner === 'cursor' && c.rootKey === 'cursor-projects'));
const card = (id, rel) => cards.find((c) => c.sessionId === id && c.rel === rel);
assert.equal(card(PARENT, relOf(PARENT)).title, '把重试改成指数退避');
assert.equal(card(PARENT, relOf(PARENT)).cwd, WS, 'the trust file names the workspace');
const sub = card(CHILD, subRelOf(CHILD));
assert.ok(sub.subagent && sub.parentSessionId === PARENT && sub.cwd === WS, 'a subagent card names its parent and shares the folder');
assert.equal(card(STRAY, goneRel).cwd, '/old/gone_app', 'a path the transcript touched stands in for a missing trust file');
assert.equal(card(CHILD, quietRel).cwd, null, 'no evidence, no workspace');
const groups = groupByCwd(cards);
assert.ok(groups.some((gr) => gr.cwd === WS) && groups.some((gr) => gr.cwd === '/old/gone_app'), 'cards group by the resolved workspace');
console.log('cursor: atlas cards from heads; workspace from the trust file, else a touched path, else unfiled');

rmSync(dir, { recursive: true, force: true });
console.log('ok');
