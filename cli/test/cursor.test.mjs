// Cursor agent transcripts in the why layer. The log names nothing about
// itself: the session id is the file name, a turn is a line number, the
// workspace comes from the project folder (its `.workspace-trusted`, else its
// encoded name checked against directories that exist, else a path a tool
// call named), and no tool result is ever recorded. Own fixture store so the
// counts in why.test.mjs stay what they are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'weft.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'td-cursor-'));
const home = join(tmp, 'home'); const root = join(tmp, 'cursor');
const slugOf = (p) => p.replace(/[^A-Za-z0-9]/g, '-').replace(/^-+/, '');
const L = (o) => JSON.stringify(o);
const user = (text) => L({ role: 'user', message: { content: [{ type: 'text', text }] } });
const asked = (stamp, q) => user(`<timestamp>${stamp}</timestamp>\n<user_query>\n${q}\n</user_query>`);
const agent = (...content) => L({ role: 'assistant', message: { content } });
const say = (text) => ({ type: 'text', text });
const call = (name, input) => ({ type: 'tool_use', name, input });
const ended = L({ type: 'turn_ended', status: 'success' });
/** one transcript file where Cursor would put it; returns its path */
const transcript = (slug, id, lines, parent) => {
  const dir = parent ? join(root, slug, 'agent-transcripts', parent, 'subagents') : join(root, slug, 'agent-transcripts', id);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id}.jsonl`);
  writeFileSync(file, lines.join('\n') + '\n');
  return file;
};

// A: a trusted workspace. The folder name is deliberately NOT the encoded path:
// `.workspace-trusted` is what names the workspace.
const proj = join(tmp, 'proj'); mkdirSync(join(proj, 'src'), { recursive: true }); mkdirSync(join(proj, '.git'));
const api = join(proj, 'src', 'api.ts'); const util = join(proj, 'src', 'util.ts'); const readme = join(proj, 'README.md');
const A = '11111111-1111-4111-8111-111111111111'; const CHILD = '22222222-2222-4222-8222-222222222222';
mkdirSync(join(root, 'trusted-project'), { recursive: true });
writeFileSync(join(root, 'trusted-project', '.workspace-trusted'), L({ trustedAt: '2026-09-06T10:00:00.000Z', workspacePath: proj }));
const fileA = transcript('trusted-project', A, [
  asked('Sunday, Sep 6, 2026, 6:00 PM (UTC+8)', '把 api.ts 的重试改成退避'),
  agent(say('先看一下。'), call('Read', { path: api, offset: 10, limit: 20 })),
  agent(call('StrReplace', { path: api, old_string: 'x = retry(1)', new_string: 'x = backoff(1)' })),
  agent(say('改好了。\n\n重试改成指数退避，接口不变。')),
  ended,
  // the client's own message after an interruption: not a question, the turn goes on
  user('Your previous response was interrupted. Continue from where you left off.'),
  agent(call('ApplyPatch', `*** Begin Patch\n*** Update File: ${util}\n@@\n-const a = 1;\n+const a = 2;\n*** End Patch`)),
  ended,
  // injected context with no question in it
  user('<timestamp>Sunday, Sep 6, 2026, 6:05 PM (UTC+8)</timestamp>\n<available_subagent_types>\nexplore\n</available_subagent_types>'),
  asked('Sunday, Sep 6, 2026, 6:10 PM (UTC+8)', '写个 README 并让子代理检查'),
  agent(call('Write', { path: readme, contents: '# Demo\n' }), call('Task', { description: 'check readme', subagent_type: 'explore', prompt: 'Check the README for typos' }), call('Shell', { command: 'npm test', working_directory: proj })),
  agent(say('README 写好了。')),
  ended,
]);
const fileChild = transcript('trusted-project', CHILD, [
  asked('Sunday, Sep 6, 2026, 6:10 PM (UTC+8)', 'Check the README for typos'),
  agent(call('ReadFile', { path: readme })),
  agent(say('No typos.')),
], A);

// B: never trusted, but the folder's name decodes to exactly one directory that exists
const appB = join(tmp, 'work', 'my_app'); mkdirSync(appB, { recursive: true });
const fileB = transcript(slugOf(appB), '33333333-3333-4333-8333-333333333333', [
  asked('Sunday, Sep 6, 2026, 7:00 PM (UTC+8)', 'what does this app do'),
  agent(say('It is a demo.')),
]);

// C: the workspace is gone; a path a tool call named still encodes to the folder's name
const gone = '/weft-fixture-no-such-dir/gone_app';
const fileC = transcript(slugOf(gone), '44444444-4444-4444-8444-444444444444', [
  asked('Sunday, Sep 6, 2026, 8:00 PM (UTC+8)', 'read the config'),
  agent(call('Read', { path: '/somewhere/else/notes.md' }), call('Read', { path: `${gone}/config/app.json` })),
]);

// D: two directories encode to the same name — no way to tell, so no workspace
mkdirSync(join(tmp, 'twins', 'a-b', 'c'), { recursive: true }); mkdirSync(join(tmp, 'twins', 'a', 'b-c'), { recursive: true });
const fileD = transcript(slugOf(join(tmp, 'twins', 'a-b', 'c')), '55555555-5555-4555-8555-555555555555', [
  asked('Sunday, Sep 6, 2026, 9:00 PM (UTC+8)', 'which one am I in'),
  agent(say('Cannot tell.')),
]);

const env = { ...process.env, WEFT_HOME: home, WEFT_SESSION_ROOTS: root };
const run = (...a) => execFileSync(process.execPath, [CLI, ...a], { env, cwd: proj, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const eventsOf = (file) => run('events', file).split('\n').filter(Boolean).map((l) => JSON.parse(l));
const started = (file) => eventsOf(file).find((e) => e.kind === 'session.started');

test('index reads Cursor transcripts: a question opens a turn, injected messages do not', () => {
  assert.match(run('index'), /indexed 5 sessions \(0 unchanged, 0 not sessions, 0 gone\)/);
  const ev = eventsOf(fileA);
  const turns = ev.filter((e) => e.kind === 'turn.started');
  assert.equal(turns.length, 2, 'the interrupted-continue line and the injected catalog open no turn');
  assert.equal(turns[0].at, '2026-09-06T10:00:00.000Z', 'the client stamp, read with its UTC offset');
  assert.equal(turns[1].at, '2026-09-06T10:10:00.000Z');
  assert.equal(started(fileA).runner, 'cursor');
});

test('the session is named by its file, a turn by its line', () => {
  const ev = eventsOf(fileA);
  const turns = ev.filter((e) => e.kind === 'turn.started');
  assert.equal(started(fileA).sessionId, `cursor:${A}`);
  assert.equal(turns[0].turnId, `cursor:${A}#${A}-L1`);
  assert.equal(turns[1].turnId, `cursor:${A}#${A}-L10`);
});

test('an edit is the footprint, rendered as a diff; a patch names its file in its header', () => {
  const why = run('why', 'src/api.ts');
  assert.match(why.split('\n')[0], /1 turn in 1 session$/);
  assert.match(why, /cursor  「把 api\.ts 的重试改成退避」/);
  assert.match(why, /✏️ edit .*L10-29/);
  assert.match(why, /Δ x = retry\(1\) → x = backoff\(1\)/);
  // the patch came after the interruption and still belongs to the first question
  const patched = run('why', 'src/util.ts');
  assert.match(patched, /cursor  「把 api\.ts 的重试改成退避」/);
  assert.match(patched, /Δ const a = 1; → const a = 2;/);
});

test('no result is recorded, so none is reported', () => {
  const ev = eventsOf(fileA);
  assert.equal(ev.filter((e) => e.kind === 'tool.called').length, 6);
  assert.equal(ev.filter((e) => e.kind === 'tool.completed').length, 0);
});

test('a subagent transcript is its own source, marked as one, in its parent workspace', () => {
  const s = started(fileChild);
  assert.equal(s.sessionId, `cursor:${CHILD}`);
  assert.equal(s.subagent, true);
  assert.equal(s.cwd, proj);
  assert.match(run('why', 'README.md', '--include-read').split('\n')[0], /2 turns in 2 sessions$/);
});

test('the workspace: trusted file, else the one directory the folder name decodes to, else a named path, else none', () => {
  assert.equal(started(fileA).cwd, proj);
  assert.equal(started(fileB).cwd, appB);
  assert.equal(started(fileC).cwd, gone);
  assert.equal(started(fileD).cwd, undefined, 'two candidates are no answer');
});

test('find and recall reach the words and the diff', () => {
  assert.match(run('find', '指数退避', '--in', 'a'), /1 turn in 1 session/);
  const rec = run('recall', A.slice(0, 8), '0');
  assert.ok(rec.includes('把 api.ts 的重试改成退避') && rec.includes('+++ new\n') && rec.includes('x = backoff(1)'));
  assert.ok(!rec.includes('<user_query>') && !rec.includes('<timestamp>'), 'the client wrappers are not the question');
});

test('purge, then the fixture goes', () => { run('purge'); rmSync(tmp, { recursive: true, force: true }); });
