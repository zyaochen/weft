// find, on its own small store: phrases the text file stores escaped (quotes,
// backslashes, line breaks) and phrases copied from a snippet, where every
// run of whitespace prints as one space. Run with `npm test` in cli/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'weft.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'td-find-'));
const ccRoot = join(tmp, 'claude'); const home = join(tmp, 'home');
const proj = join(tmp, 'proj'); mkdirSync(proj, { recursive: true });
mkdirSync(join(ccRoot, 'proj'), { recursive: true });
const cc = (sid, uuid, parent, type, content, at) => JSON.stringify({ type, uuid, parentUuid: parent, sessionId: sid, cwd: proj, isSidechain: false, timestamp: at, message: { role: type, content } });
writeFileSync(join(ccRoot, 'proj', 'esc-1.jsonl'), [
  cc('esc-1', 'u1', null, 'user', 'Why does print("hello") fail under C:\\Users\\dev on this box?', '2026-09-01T10:00:00.000Z'),
  cc('esc-1', 'a1', 'u1', 'assistant', [{ type: 'text', text: 'Two causes.\n\nThe retry budget is spent before the stream opens,\nso the proxy drops\tthe connection.' }], '2026-09-01T10:00:05.000Z'),
].join('\n'));
// the same two words a long way apart, in a newer session
writeFileSync(join(ccRoot, 'proj', 'far-1.jsonl'), [
  cc('far-1', 'u2', null, 'user', 'How large is the budget for this quarter?', '2026-09-02T10:00:00.000Z'),
  cc('far-1', 'a2', 'u2', 'assistant', [{ type: 'text', text: `The budget covers three teams. ${'Each team files its own plan. '.repeat(12)}A failed upload gets one retry.` }], '2026-09-02T10:00:05.000Z'),
].join('\n'));

const env = { ...process.env, WEFT_HOME: home, WEFT_SESSION_ROOTS: ccRoot };
const run = (...a) => execFileSync(process.execPath, [CLI, ...a], { env, cwd: proj, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const head = (out) => out.split('\n')[0];

test('find: a phrase with double quotes or backslashes is found, as typed', () => {
  run('index');
  assert.match(head(run('find', 'print("hello")')), /1 turn in 1 session/);
  assert.match(run('find', 'print("hello")'), /Q: Why does print\("hello"\) fail/);
  assert.match(head(run('find', 'C:\\Users\\dev')), /1 turn in 1 session/);
  // the escape itself is not text: nothing in the session says \n or \"
  assert.match(head(run('find', 'causes.\\n')), /0 turns/);
  assert.match(head(run('find', 'print(\\"hello')), /0 turns/);
});

test('find: a phrase across a line break or a tab matches, the way a snippet prints it', () => {
  const across = run('find', 'Two causes. The retry budget');
  assert.match(head(across), /1 turn in 1 session/);
  assert.match(across, /A: Two causes\. The retry budget is spent/);
  assert.match(head(run('find', 'opens, so the proxy drops the connection')), /1 turn in 1 session/);
  // and the other way round: extra spaces in what was typed
  assert.match(head(run('find', 'retry   budget')), /1 turn in 1 session/);
  // order still counts: these are the same words, not the same phrase
  assert.match(head(run('find', 'budget retry')), /0 turns/);
});

test('find: when no turn says the phrase, the turns that say every word of it are listed apart', () => {
  const out = run('find', 'budget retry');
  assert.match(head(out), /0 turns in 0 sessions/, 'the count on the first line is still the phrase');
  assert.match(out, /no turn says that phrase; 2 turns in 2 sessions say every word of it/);
  // the words closest together first, though the other session is newer
  const lines = out.split('\n').filter((l) => /^ {4}[QAM]: /.test(l));
  assert.equal(lines.length, 2);
  assert.match(lines[0], /A: .*The retry budget is spent/);
  assert.match(lines[1], /A: .*The budget covers three teams.* … .*gets one retry/);
  assert.doesNotMatch(out, /try another wording/);
  // a phrase some turn does say never falls back
  assert.doesNotMatch(run('find', 'retry budget'), /every word/);
  // every word has to be there, and in one field: "quarter" is asked, "retry" is answered
  assert.match(run('find', 'budget retry absent'), /try another wording/);
  assert.match(run('find', 'quarter retry'), /try another wording/);
  // one word is its own phrase: nothing to fall back to
  assert.match(run('find', 'absentword'), /try another wording/);
  // --in narrows the fallback too
  assert.match(run('find', 'budget retry', '--in', 'q'), /try another wording/);
  assert.match(run('find', 'budget retry', '--in', 'a'), /2 turns in 2 sessions say every word/);
  assert.match(run('find', 'budget retry', '--limit', '1'), /say every word of it {2}\(showing 1, --limit for more\)/);
});

test('find --json: the phrase count stays the phrase; the word matches sit under their own key', () => {
  const near = JSON.parse(run('find', 'budget retry', '--json'));
  assert.equal(near.turns, 0);
  assert.deepEqual(near.hits, []);
  assert.equal(near.words.turns, 2);
  assert.equal(near.words.sessions, 2);
  assert.deepEqual(near.words.hits.map((h) => h.session), ['esc-1', 'far-1']);
  assert.equal(near.words.hits[0].where, 'A');
  const said = JSON.parse(run('find', 'retry budget', '--json'));
  assert.equal(said.turns, 1);
  assert.equal(said.words, undefined);
  assert.equal(JSON.parse(run('find', 'absentword', '--json')).words, undefined);
});

test('find: a blank phrase names nothing', () => {
  assert.match(head(run('find', '   ')), /0 turns/);
  assert.equal(JSON.parse(run('find', ' ', '--json')).turns, 0);
});
