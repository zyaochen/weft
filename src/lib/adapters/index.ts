import type { ImportableConversation } from '../import-chat';
import type { CursorOrigin } from './cursor-origin';

/** What a session file's place on disk adds to what the file says. Only a
 *  runner whose log names neither itself nor its workspace (a Cursor
 *  transcript) needs it; without it such a session still opens, under a
 *  name derived from its content and with no workspace. */
export type SessionOrigin = CursorOrigin;

// Runner session dispatch: each adapter probes the text and answers null
// when the shape isn't its own. Order is by strictness of the signature
// (both look for distinctive line shapes, so misfires don't happen — but
// the contract is: first recognizer wins).
export async function anyRunnerSessionConversation(text: string, origin?: SessionOrigin): Promise<ImportableConversation | null> {
  const { claudeCodeSessionConversation } = await import('./claude-code-session');
  const cc = claudeCodeSessionConversation(text);
  if (cc) return cc;
  const { codexSessionConversation } = await import('./codex-session');
  const codex = codexSessionConversation(text);
  if (codex) return codex;
  const { dshSessionConversation } = await import('./dsh-session');
  const dsh = dshSessionConversation(text);
  if (dsh) return dsh;
  const { piSessionConversation } = await import('./pi-session');
  const pi = piSessionConversation(text);
  if (pi) return pi;
  const { cursorSessionConversation } = await import('./cursor-session');
  return cursorSessionConversation(text, origin);
}

/** Streaming dispatch: chunks of line-aligned text flow through EVERY
 *  collector (their per-line cost is one JSON.parse and their state stays
 *  small); whichever recognizes the session wins, claude-code first —
 *  same precedence as the string path. This is the ONLY road for sessions
 *  too big for one V8 string (a 619MB rollout is a real file). */
export async function streamRunnerConversation(
  read: () => Promise<string | null>,
  origin?: SessionOrigin,
): Promise<ImportableConversation | null> {
  const { ClaudeSessionCollector } = await import('./claude-code-session');
  const { CodexSessionCollector } = await import('./codex-session');
  const { DshSessionCollector } = await import('./dsh-session');
  const { PiSessionCollector } = await import('./pi-session');
  const { CursorSessionCollector } = await import('./cursor-session');
  const cursor = new CursorSessionCollector(origin);
  const cc = new ClaudeSessionCollector();
  const codex = new CodexSessionCollector();
  const dsh = new DshSessionCollector();
  const pi = new PiSessionCollector();
  let carry = '';
  for (let chunk = await read(); chunk !== null; chunk = await read()) {
    if (!chunk) continue;
    const text = carry + chunk;
    const lines = text.split('\n');
    carry = lines.pop() ?? '';
    for (const ln of lines) { cc.feedLine(ln); codex.feedLine(ln); dsh.feedLine(ln); pi.feedLine(ln); cursor.feedLine(ln); }
  }
  if (carry) { cc.feedLine(carry); codex.feedLine(carry); dsh.feedLine(carry); pi.feedLine(carry); cursor.feedLine(carry); }
  return cc.toConversation() ?? codex.toConversation() ?? dsh.toConversation() ?? pi.toConversation() ?? cursor.toConversation();
}

/** Harvest dispatch: whichever adapter recognizes the session builds the
 *  branch that hangs off the experiment's departure node. */
export async function anyRunnerSessionAsBranch(
  text: string,
  anchorNode: { id: string; x: number; y: number },
  origin?: SessionOrigin,
): Promise<{ nodes: import('../../types').ThoughtNode[]; edges: import('../../types').ThoughtEdge[]; turnCount: number } | null> {
  const { claudeCodeSessionAsBranch } = await import('./claude-code-session');
  const cc = claudeCodeSessionAsBranch(text, anchorNode);
  if (cc) return cc;
  const { codexSessionAsBranch } = await import('./codex-session');
  const codex = codexSessionAsBranch(text, anchorNode);
  if (codex) return codex;
  const { dshSessionAsBranch } = await import('./dsh-session');
  const dsh = dshSessionAsBranch(text, anchorNode);
  if (dsh) return dsh;
  const { piSessionAsBranch } = await import('./pi-session');
  const pi = piSessionAsBranch(text, anchorNode);
  if (pi) return pi;
  const { cursorSessionAsBranch } = await import('./cursor-session');
  return cursorSessionAsBranch(text, anchorNode, origin);
}
