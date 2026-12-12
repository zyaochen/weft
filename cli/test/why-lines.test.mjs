// `why <path>:<line>`: which recorded turn wrote the text that stands on a
// line now. A text match against the file on disk, read off the source
// sessions again: so the fixtures here are a file on disk plus the sessions
// that wrote parts of it, and a few lines nobody recorded. Own fixture
// store so the counts in why.test.mjs stay what they are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(CLI_DIR, 'dist', 'weft.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'td-lines-'));
const ccRoot = join(tmp, 'claude'); const cxRoot = join(tmp, 'codex'); const home = join(tmp, 'home');
const proj = join(tmp, 'proj'); mkdirSync(join(proj, 'src'), { recursive: true }); mkdirSync(join(proj, '.git'));
mkdirSync(join(ccRoot, 'proj'), { recursive: true }); mkdirSync(join(cxRoot, '2026/09/01'), { recursive: true });
const api = join(proj, 'src', 'api.ts'); const big = join(proj, 'src', 'big.ts');

// the file as it is on disk now
writeFileSync(api, [
  "import { retry } from './retry';",          // 1  written by the first turn
  '',                                          // 2  generic
  'export function load() {',                  // 3  first turn
  '\tconst limit = backoff(3);',               // 4  second turn's edit (tab-indented here, spaces in the call)
  '  return retry(fetchAll, limit);',          // 5  first turn, and again by the third
  '}',                                         // 6  generic
  '',                                          // 7  generic
  '// tuned by hand',                          // 8  nobody recorded this
  'export const timeout = 5000;',              // 9  a patch wrote this text into ANOTHER file
  'export const pageSize = 50;',               // 10 the patch
].join('\n') + '\n');
// 2000 lines, each over 20 characters: the Write that made them is longer than what an adapter keeps of a call
const bigLines = Array.from({ length: 2000 }, (_, i) => `export const value${i} = ${i};`);
writeFileSync(big, bigLines.join('\n') + '\n');

const L = (o) => JSON.stringify(o);
const cc = (uuid, parent, type, content, at) => L({ type, uuid, parentUuid: parent, sessionId: 'sid-l', cwd: proj, isSidechain: false, timestamp: at, message: { role: type, content } });
const use = (id, name, input) => ({ type: 'tool_use', id, name, input });
const ok = (id) => [{ type: 'tool_result', tool_use_id: id, content: 'ok' }];
const D1 = '2026-08-01T10:00:00.000Z'; const D2 = '2026-08-02T10:00:00.000Z'; const D4 = '2026-08-04T10:00:00.000Z'; const D5 = '2026-08-05T10:00:00.000Z';
writeFileSync(join(ccRoot, 'proj', 'sid-l.jsonl'), [
  cc('u1', null, 'user', '建一个 api.ts，带重试', D1),
  cc('a1', 'u1', 'assistant', [use('t1', 'Write', { file_path: api, content: "import { retry } from './retry';\n\nexport function load() {\n  const limit = 3;\n  return retry(fetchAll, limit);\n}\n" })], D1),
  cc('r1', 'a1', 'user', ok('t1'), D1),
  cc('a2', 'r1', 'assistant', [{ type: 'text', text: '建好了。' }], D1),
  cc('u2', 'a2', 'user', '重试次数换成退避', D2),
  cc('a3', 'u2', 'assistant', [use('t2', 'Edit', { file_path: api, old_string: '  const limit = 3;', new_string: '  const limit = backoff(3);' })], D2),
  cc('r2', 'a3', 'user', ok('t2'), D2),
  cc('a4', 'r2', 'assistant', [{ type: 'text', text: '换好了。\n\n固定次数改成退避，免得打爆上游。' }], D2),
  cc('u3', 'a4', 'user', '把 limit 重新传回去', D4),
  cc('a5', 'u3', 'assistant', [use('t3', 'Edit', { file_path: api, old_string: '  return retry(fetchAll);', new_string: '  return retry(fetchAll, limit);' })], D4),
  cc('r3', 'a5', 'user', ok('t3'), D4),
  cc('a6', 'r3', 'assistant', [{ type: 'text', text: '传回去了。' }], D4),
  cc('u4', 'a6', 'user', '生成一张大表', D5),
  cc('a7', 'u4', 'assistant', [use('t4', 'Write', { file_path: big, content: bigLines.join('\n') + '\n' })], D5),
  cc('r4', 'a7', 'user', ok('t4'), D5),
  cc('a8', 'r4', 'assistant', [{ type: 'text', text: '生成了。' }], D5),
].join('\n'));
// codex: one patch, two files. `timeout` goes into other.ts, never into api.ts
const cx = (type, payload) => L({ timestamp: '2026-08-03T10:00:00.000Z', type, payload });
writeFileSync(join(cxRoot, '2026/09/01', 'rollout-2026-09-01T10-00-00-cx-l.jsonl'), [
  cx('session_meta', { id: 'cx-l', cwd: proj, timestamp: '2026-08-03T10:00:00.000Z' }),
  cx('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '加一个分页大小' }] }),
  cx('response_item', { type: 'custom_tool_call', call_id: 'c1', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: src/other.ts\n@@\n+export const timeout = 5000;\n*** Update File: src/api.ts\n@@\n }\n+export const pageSize = 50;\n*** End Patch' }),
  cx('response_item', { type: 'custom_tool_call_output', call_id: 'c1', output: 'Done' }),
  cx('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '加了。' }] }),
].join('\n'));

const env = { ...process.env, WEFT_HOME: home, WEFT_SESSION_ROOTS: [ccRoot, cxRoot].join(delimiter), WEFT_CANVAS_ROOTS: join(tmp, 'none') };
const run = (...a) => execFileSync(process.execPath, [CLI, ...a], { env, cwd: proj, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const runBoth = (...a) => { const r = spawnSync(process.execPath, [CLI, ...a], { env, cwd: proj, encoding: 'utf8' }); return { out: r.stdout, err: r.stderr, status: r.status }; };
const jsonOf = (...a) => JSON.parse(run(...a, '--json'));
run('index');
// the turn numbers `why src/api.ts` gives, to hold the line answers against
const whole = jsonOf('why', 'src/api.ts');
const turnOf = (q) => whole.hits.find((h) => h.question.includes(q)).turn;

test('a line names the turn whose write or edit carried its text', () => {
  const j = jsonOf('why', 'src/api.ts:1-10');
  const line = (n) => j.lines.lines.find((l) => l.line === n);
  assert.equal(j.lines.from, 1); assert.equal(j.lines.to, 10); assert.equal(j.lines.fileLines, 10);
  assert.deepEqual(j.lines.lines.map((l) => l.status), ['written', 'generic', 'written', 'written', 'written', 'generic', 'generic', 'unrecorded', 'unrecorded', 'written']);
  assert.deepEqual(line(1).writtenBy.map((w) => [w.session, w.turn]), [['sid-l', turnOf('建一个')]]);
  assert.deepEqual(line(3).writtenBy.map((w) => w.turn), [turnOf('建一个')]);
  // the edit's new line, though the file indents it with a tab and the call with spaces
  assert.deepEqual(line(4).writtenBy.map((w) => w.turn), [turnOf('换成退避')]);
  // the patch's `+` line under THIS file's header
  assert.deepEqual(line(10).writtenBy.map((w) => w.session), ['cx-l']);
  // same text, written into another file by the same patch: not a writer of this line
  assert.deepEqual(line(9).writtenBy, []);
  assert.equal(line(8).status, 'unrecorded');
  assert.match(j.evidence.lines, /text match/);
  // the turns below the table are the ones the lines name, nothing else
  assert.deepEqual(j.hits.map((h) => h.question).sort(), ['加一个分页大小', '建一个 api.ts，带重试', '把 limit 重新传回去', '重试次数换成退避'].sort());
});

test('where several turns wrote the same text the latest is named first', () => {
  const j = jsonOf('why', 'src/api.ts:5');
  assert.equal(j.lines.lines.length, 1);
  assert.deepEqual(j.lines.lines[0].writtenBy.map((w) => w.turn), [turnOf('重新传回去'), turnOf('建一个')]);
  const text = run('why', 'src/api.ts:5');
  assert.match(text, /^why .*api\.ts:5 {2}· {2}1 line: 1 written by 2 recorded turns/);
  assert.match(text, new RegExp(`← #${turnOf('重新传回去')} .*claude-code {2}\\(\\+1 earlier\\)`));
  assert.match(text, /not proof the line has stood unchanged/);
});

test('an edit is not credited with the lines its old text already had', () => {
  // turn 2 replaced one line; lines 1, 3, 5 were in the file before it
  const j = jsonOf('why', 'src/api.ts:1-5');
  for (const n of [1, 3, 5]) assert.ok(!j.lines.lines.find((l) => l.line === n).writtenBy.some((w) => w.turn === turnOf('换成退避')), `line ${n}`);
});

test('the text answer: a table of lines, then the turns, each with the lines it wrote', () => {
  const text = run('why', 'src/api.ts:1-10');
  assert.match(text, /10 lines: 5 written by 4 recorded turns, 2 with no recorded writer, 3 too generic to attribute/);
  assert.match(text, /\n {3}6 {2}\} +· too generic\n/);
  assert.match(text, /\n {3}8 {2}\/\/ tuned by hand +· no recorded writer\n/);
  assert.match(text, /no recorded writer: typed by hand, produced by a command or a formatter/);
  assert.match(text, /Q: 建一个 api\.ts，带重试\n(.*\n)*? {4}← lines 1, 3, 5\n/);
  assert.match(text, /Q: 重试次数换成退避.*\n(.*\n)*? {4}← line 4\n/);
  assert.match(text, /Q: 加一个分页大小\n(.*\n)*? {4}← line 10\n/);
});

test('a patch over two files shows each file its own change, not the patch\'s first', () => {
  const text = run('why', 'src/api.ts');
  assert.match(text, /Δ ∅ → export const pageSize = 50;/);
  assert.doesNotMatch(text, /timeout = 5000/, 'that line went into other.ts');
  assert.match(run('why', 'src/other.ts', '--json'), /"change": ?"∅ → export const timeout = 5000;"/);
});

test('a column, quotes and an absolute path are all the same question', () => {
  const want = jsonOf('why', 'src/api.ts:4').lines;
  assert.deepEqual(jsonOf('why', 'src/api.ts:4:12').lines, want);
  assert.deepEqual(jsonOf('why', `${api}:4`).lines, want);
  assert.deepEqual(jsonOf('why', '@src/api.ts:4').lines, want);
  // a range past the end stops at the last line
  assert.equal(jsonOf('why', 'src/api.ts:9-400').lines.to, 10);
  // a URL's port is not a line
  assert.match(run('why', 'https://nowhere.example:8080'), /^why https:\/\/nowhere\.example:8080 {2}· {2}no session touched this file/);
});

test('a line that is not there, or a file that is gone, is an error, not an empty answer', () => {
  const past = runBoth('why', 'src/api.ts:11');
  assert.equal(past.status, 1); assert.match(past.err, /has 10 lines/); assert.equal(past.out, '');
  // other.ts was patched in a recorded session but is not on disk
  const gone = runBoth('why', 'src/other.ts:1');
  assert.equal(gone.status, 1); assert.match(gone.err, /cannot read .*other\.ts/);
});

test('a file no recorded turn changed says so, once, instead of line by line', () => {
  const hand = join(proj, 'src', 'hand.ts');
  writeFileSync(hand, 'export const typedByHand = true;\n');
  // a read is history enough to resolve the path; it writes nothing
  const cc2 = (uuid, parent, type, content) => L({ type, uuid, parentUuid: parent, sessionId: 'sid-r', cwd: proj, isSidechain: false, timestamp: D5, message: { role: type, content } });
  writeFileSync(join(ccRoot, 'proj', 'sid-r.jsonl'), [
    cc2('u1', null, 'user', '看一眼 hand.ts'),
    cc2('a1', 'u1', 'assistant', [use('t1', 'Read', { file_path: hand })]),
    cc2('r1', 'a1', 'user', ok('t1')),
    cc2('a2', 'r1', 'assistant', [{ type: 'text', text: '看了。' }]),
  ].join('\n'));
  const j = jsonOf('why', 'src/hand.ts:1');
  assert.equal(j.lines.changeTurns, 0); assert.equal(j.lines.lines[0].status, 'unrecorded'); assert.deepEqual(j.hits, []);
  assert.match(run('why', 'src/hand.ts:1'), /no recorded turn wrote or edited this file: typed by hand/);
  assert.equal(jsonOf('why', 'src/api.ts:1').lines.changeTurns, 4);
});

test('--check takes the path with a line on it and answers for the file', () => {
  assert.equal(run('why', '--check', 'src/api.ts:4'), run('why', '--check', 'src/api.ts'));
});

test('a call longer than the adapter keeps is credited only with the whole lines that survived, and says so', () => {
  const head = jsonOf('why', 'src/big.ts:1-3');
  assert.deepEqual(head.lines.lines.map((l) => l.status), ['written', 'written', 'written']);
  assert.equal(head.lines.clipped, 1);
  const tail = jsonOf('why', 'src/big.ts:1998-2000');
  assert.deepEqual(tail.lines.lines.map((l) => l.status), ['unrecorded', 'unrecorded', 'unrecorded']);
  assert.match(run('why', 'src/big.ts:2000'), /1 long call read only up to its first \d+ characters/);
  // a range is cut, and the cut is stated
  const wide = jsonOf('why', 'src/big.ts:1-2000');
  assert.equal(wide.lines.to, 400);
  assert.match(run('why', 'src/big.ts:1-2000'), /range cut to 400 lines/);
});

test('a change turn whose session file is gone is counted, not silently dropped', () => {
  // an index of its own, so the other tests keep theirs
  const home2 = join(tmp, 'home2'); const cx2 = join(tmp, 'codex2', '2026/09/01'); mkdirSync(cx2, { recursive: true });
  const rollout = join(cx2, 'rollout-2026-09-01T10-00-00-cx-g.jsonl');
  writeFileSync(rollout, [
    cx('session_meta', { id: 'cx-g', cwd: proj, timestamp: '2026-08-03T10:00:00.000Z' }),
    cx('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '加一个分页大小' }] }),
    cx('response_item', { type: 'custom_tool_call', call_id: 'c1', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: src/api.ts\n@@\n+export const pageSize = 50;\n*** End Patch' }),
    cx('response_item', { type: 'custom_tool_call_output', call_id: 'c1', output: 'Done' }),
    cx('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '加了。' }] }),
  ].join('\n'));
  const env2 = { ...env, WEFT_HOME: home2, WEFT_SESSION_ROOTS: join(tmp, 'codex2') };
  const run2 = (...a) => execFileSync(process.execPath, [CLI, ...a], { env: env2, cwd: proj, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  run2('index');
  assert.equal(JSON.parse(run2('why', 'src/api.ts:10', '--json')).lines.lines[0].status, 'written');
  rmSync(rollout);
  // --no-refresh: the index still lists the session, the file behind it is gone
  const j = JSON.parse(run2('why', 'src/api.ts:10', '--json', '--no-refresh'));
  assert.equal(j.lines.lines[0].status, 'unrecorded'); assert.equal(j.lines.unread, 1);
  assert.match(run2('why', 'src/api.ts:10', '--no-refresh'), /1 change turn could not be read again/);
});

test('the MCP tool takes the lines as an argument, or on the path', async () => {
  const frames = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'why_file', arguments: { path: 'src/api.ts', lines: '4' } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'why_file', arguments: { path: 'src/api.ts:4' } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'why_file', arguments: { path: 'src/api.ts', lines: 'four' } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'why_file', arguments: { path: 'src/api.ts', lines: '99' } } },
    { jsonrpc: '2.0', id: 6, method: 'tools/list' },
  ];
  const msgs = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, 'mcp'], { env, cwd: proj });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', () => resolve(out.split('\n').filter(Boolean).map((l) => JSON.parse(l))));
    child.on('error', reject);
    for (const f of frames) child.stdin.write(`${JSON.stringify(f)}\n`);
    child.stdin.end();
  });
  const textOf = (id) => msgs.find((m) => m.id === id).result.content[0].text;
  assert.equal(textOf(2), run('why', 'src/api.ts:4').trimEnd());
  assert.equal(textOf(3), textOf(2));
  for (const [id, re] of [[4, /lines must be a line number or a range/], [5, /has 10 lines/]]) {
    const m = msgs.find((x) => x.id === id);
    assert.ok(m.result?.isError || m.error, `call ${id} is reported as an error`);
    assert.match(m.result?.content?.[0]?.text ?? m.error.message, re);
  }
  const tool = msgs.find((m) => m.id === 6).result.tools.find((t) => t.name === 'why_file');
  assert.ok(tool.inputSchema.properties.lines, 'the schema names the argument');
});

test('writtenLines: what each kind of call put into a file', async () => {
  const entry = join(tmp, 'entry.mjs'); const out = join(tmp, 'lines.mjs');
  writeFileSync(entry, `export * from ${JSON.stringify(join(CLI_DIR, '..', 'src', 'lib', 'events', 'lines.ts'))};\n`);
  await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
  const { writtenLines, callClipped, isGenericLine, lineKey } = await import(out);
  const same = (p) => p === 'a.ts';
  const tool = (op, call, paths = ['a.ts']) => ({ name: 't', call, result: '', truncated: false, paths, op });

  assert.deepEqual(writtenLines(tool('write', 'a.ts\n\none\ntwo'), same), ['one', 'two']);
  assert.equal(writtenLines(tool('write', 'b.ts\n\none', ['b.ts']), same), null, 'another file');
  assert.equal(writtenLines(tool('read', 'a.ts'), same), null, 'not a change');
  // one edit: the new text minus what the old text already had
  assert.deepEqual(writtenLines(tool('edit', 'a.ts\n--- old\nkeep\nx = 1\n+++ new\nkeep\nx = 2\ny = 3'), same), ['x = 2', 'y = 3']);
  assert.deepEqual(writtenLines(tool('edit', 'a.ts (replace all)\n--- old\nfoo\n+++ new\nbar'), same), ['bar']);
  // a batched edit: several blocks under the same header
  assert.deepEqual(writtenLines(tool('edit', 'a.ts\n--- old\na\n+++ new\nb\n\na.ts\n--- old\nc\n+++ new\nd\ne'), same), ['b', 'd', 'e']);
  // a patch: `+` lines under this file's Add or Update header only
  const patch = '*** Begin Patch\n*** Add File: a.ts\n+one\n*** Update File: b.ts\n@@\n-x\n+not mine\n*** Delete File: a.ts\n*** Update File: a.ts\n@@\n ctx\n-old\n+two\n*** End Patch';
  assert.deepEqual(writtenLines(tool('edit', patch, ['a.ts', 'b.ts']), same), ['one', 'two']);
  assert.equal(writtenLines(tool('edit', '*** Begin Patch\n*** Update File: b.ts\n+x\n*** End Patch', ['b.ts']), same), null);
  // a clipped call: the half line before the cut is dropped
  const clipped = tool('write', 'a.ts\n\nfull line\nhalf li\n…[truncated, 99999 chars total]');
  assert.equal(callClipped(clipped), true);
  assert.deepEqual(writtenLines(clipped, same), ['full line']);
  // clipped inside an edit's old text: nothing can be said
  assert.deepEqual(writtenLines(tool('edit', 'a.ts\n--- old\nlong old te\n…[truncated, 99999 chars total]'), same), []);

  assert.equal(lineKey('\t  x = 1;  '), 'x = 1;');
  // fewer than three letters or digits, or a bare keyword
  for (const l of ['', '  }', ');', '*/', '} else {', 'return;', 'end', '# -', 'x = 1']) assert.equal(isGenericLine(l), true, JSON.stringify(l));
  for (const l of ['return x + 1;', 'const a = 1;', 'count = 1', '// tuned by hand', 'elsewhere()']) assert.equal(isGenericLine(l), false, JSON.stringify(l));
});

test.after(() => rmSync(tmp, { recursive: true, force: true }));
