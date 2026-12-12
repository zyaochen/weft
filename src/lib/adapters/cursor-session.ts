import type { ThoughtNode, ThoughtEdge } from '../../types';
import { makeNode, type ImportableConversation } from '../import-chat';
import { autoLayout } from '../layout';
import { generateId } from '../../utils';
import {
  cursorWorkspaceFromPaths, cursorQuestionOf, isCursorMessage, type CursorOrigin,
} from './cursor-origin';
import {
  turnsToBranch, seedPlaque, toolAttachments, dropSelfCommandTurns, toolOpOf, toolScope, clipText,
  attachSubagentBranches, adoptSubagentSessions,
  ARTIFACT_CALL_LIMIT, TOOL_CALL_LIMIT, type RunnerTool, type RunnerTurn, type SubagentSession,
} from './shared';

// Cursor agent-transcript importer — the continuity layer's READ direction
// for the Cursor agent. A transcript is a JSONL under ~/.cursor/projects/
// <project>/agent-transcripts/<id>/<id>.jsonl; the subagents it spawned sit
// beside it in <id>/subagents/<child id>.jsonl. Each line is one message,
// `{ role, message: { content: [text | tool_use] } }`, or a `turn_ended`
// marker. It is the thinnest log of the runners read here, and the
// projection says so instead of filling the gaps:
//   - NO id inside the file. The session is named by its file name, a line by
//     its line number (the file only grows, so the number stays put).
//   - NO cwd inside the file. The project folder's name is the workspace path
//     with every non-alphanumeric character turned into `-`, which cannot be
//     read backwards; the workspace is what the folder's own
//     `.workspace-trusted` says, else the prefix of a path a tool call named
//     that encodes to the folder's name, else unknown.
//   - NO tool results. A call is recorded, what came back is not, so a call
//     that failed cannot be told from one that landed.
//   - Time is the `<timestamp>` the client put in front of the question, to
//     the minute.
//
// Projection rules (v0):
//   - A TURN = one user message that carries a question, plus everything the
//     agent did until the next one. The question is the `<user_query>` body;
//     the wrappers the client adds around it (timestamp, tool catalogs,
//     attached skills) are not the user's words.
//   - A user line with no question — injected context, or the client's
//     "continue" after an interruption — opens no turn: what follows belongs
//     to the turn in progress.
//   - Task / Subagent calls are delegated runs; a child transcript is paired
//     by the prompt it opens with, else by time.
// The source file is never written — read-only by contract.

export { cursorOriginOf, cursorSlugOf, cursorTrustFile, cursorTrustedWorkspace, type CursorOrigin } from './cursor-origin';

interface CursorBlock { type?: string; text?: string; name?: string; input?: unknown }

interface CursorLine {
  type?: string;
  role?: string;
  message?: { content?: CursorBlock[] | string };
}

interface CursorToolInput {
  path?: string; contents?: string; old_string?: string; new_string?: string; replace_all?: boolean;
  command?: string; working_directory?: string; target_directory?: string;
  subagent_type?: string; description?: string; prompt?: string;
}

const textOf = (content: CursorBlock[] | string | undefined): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text as string).join('\n');
};

/** The files an ApplyPatch call names: its patch headers, never a guess from the body. */
function patchPaths(patch: string): string[] {
  const out: string[] = [];
  for (const m of patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) out.push(m[1].trim());
  return out;
}

/** One tool call as every runner's reads: a write shows its file, an edit its diff, a shell call
 *  its command. `seen` collects the absolute paths the call named, for the workspace. */
function toolOf(name: string, input: unknown, seen: string[]): RunnerTool {
  const op = toolOpOf(name);
  const base = { name, result: '', op, noResult: true as const };
  if (typeof input === 'string') {
    // ApplyPatch takes the patch itself, not an object
    const paths = op === 'edit' ? patchPaths(input) : [];
    seen.push(...paths);
    const c = clipText(input, op === 'edit' ? ARTIFACT_CALL_LIMIT : TOOL_CALL_LIMIT);
    return { ...base, call: c.text, truncated: c.truncated, ...(paths.length ? { paths } : {}) };
  }
  const i = (input && typeof input === 'object' ? input : {}) as CursorToolInput;
  for (const p of [i.path, i.working_directory, i.target_directory]) if (typeof p === 'string' && p) seen.push(p);
  const paths = (op === 'read' || op === 'write' || op === 'edit') && typeof i.path === 'string' && i.path ? [i.path] : [];
  const scope = toolScope(input);
  const c = op === 'write' && typeof i.contents === 'string' ? clipText(`${i.path ?? ''}\n\n${i.contents}`, ARTIFACT_CALL_LIMIT)
    : op === 'edit' && typeof i.new_string === 'string' ? clipText(`${i.path ?? ''}${i.replace_all ? ' (replace all)' : ''}\n--- old\n${i.old_string ?? ''}\n+++ new\n${i.new_string}`, ARTIFACT_CALL_LIMIT)
    : op === 'run' && typeof i.command === 'string' ? clipText(i.command, TOOL_CALL_LIMIT)
    : clipText(JSON.stringify(input ?? {}), TOOL_CALL_LIMIT);
  return {
    ...base, call: c.text, truncated: c.truncated,
    ...(paths.length ? { paths } : {}),
    ...(op === 'fetch' && scope.url ? { url: scope.url } : {}),
    ...(op === 'read' && scope.locator ? { locator: scope.locator } : {}),
  };
}

/** djb2, base36 — names a transcript that arrived without its file name. */
function tagOf(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export interface CursorSession {
  sessionId: string;
  title: string;
  turns: RunnerTurn[];
  cwd?: string;
  subagent: boolean;
  parentSessionId?: string;
}

/** Streaming turn collector — one line in at a time. */
export class CursorSessionCollector {
  private turns: RunnerTurn[] = [];
  private current: RunnerTurn | null = null;
  private sessionId: string | null = null;
  private cwd: string | null;
  private firstQuestion: string | null = null;
  private lineNo = 0;
  /** the first record decides: a file that does not open with a message line is someone else's */
  private state: 'unseen' | 'cursor' | 'foreign' = 'unseen';
  private readonly origin: CursorOrigin;

  constructor(origin: CursorOrigin = {}) {
    this.origin = origin;
    this.cwd = origin.cwd ?? null;
  }

  feedLine(raw: string): void {
    this.lineNo++;
    const t = raw.trim();
    if (!t || this.state === 'foreign') return;
    let l: CursorLine | null = null;
    try { l = JSON.parse(t) as CursorLine; } catch { /* not a record */ }
    const isMessage = isCursorMessage(l);
    if (this.state === 'unseen') {
      if (!isMessage) { this.state = 'foreign'; return; }
      this.state = 'cursor';
      this.sessionId = this.origin.sessionId ?? `cursor-${tagOf(t)}`;
    }
    // turn_ended and anything else that is not a message is bookkeeping
    if (isMessage && l) this.feed(l);
  }

  private flush(): void {
    const c = this.current;
    if (c && (c.question || c.response || c.tools.length)) this.turns.push(c);
    this.current = null;
  }

  private feed(l: CursorLine): void {
    const id = `${this.sessionId}-L${this.lineNo}`;
    const content = l.message?.content;
    if (l.role === 'user') {
      const { question, at } = cursorQuestionOf(textOf(content));
      if (!question) {
        if (this.current) this.current.itemIds.push(id);
        return;
      }
      this.flush();
      if (!this.firstQuestion) this.firstQuestion = question.split('\n')[0].slice(0, 80);
      this.current = { question, response: '', itemIds: [id], tools: [], ...(at ? { at } : {}) };
      return;
    }
    const cur = this.current ?? (this.current = { question: '', response: '', itemIds: [], tools: [] });
    cur.itemIds.push(id);
    const text = textOf(content).trim();
    if (text) cur.response = cur.response ? `${cur.response}\n\n${text}` : text;
    if (!Array.isArray(content)) return;
    content.forEach((b, k) => {
      if (b?.type !== 'tool_use' || typeof b.name !== 'string') return;
      const seen: string[] = [];
      const tool = toolOf(b.name, b.input, seen);
      cur.tools.push(tool);
      if (!this.cwd && this.origin.projectSlug) this.cwd = cursorWorkspaceFromPaths(this.origin.projectSlug, seen);
      if (tool.op === 'agent' && b.input && typeof b.input === 'object') {
        const i = b.input as CursorToolInput;
        const prompt = String(i.prompt ?? '');
        (cur.subagents ??= []).push({
          agent: String(i.subagent_type ?? 'agent'), task: String(i.description ?? prompt.split('\n')[0] ?? ''), output: '',
          itemIds: [`${id}-t${k}`], match: prompt, ...(cur.at ? { at: cur.at } : {}),
        });
      }
    });
  }

  finish(): CursorSession | null {
    this.flush();
    if (this.state !== 'cursor' || !this.sessionId) return null;
    const title = this.firstQuestion ?? `session ${this.sessionId.slice(0, 8)}`;
    return {
      sessionId: this.sessionId, title, turns: dropSelfCommandTurns(this.turns), subagent: !!this.origin.subagent,
      ...(this.cwd ? { cwd: this.cwd } : {}),
      ...(this.origin.parentSessionId ? { parentSessionId: this.origin.parentSessionId } : {}),
    };
  }

  toConversation(): ImportableConversation | null {
    const s = this.finish();
    if (!s || s.turns.length === 0) return null;
    return {
      title: s.title, messageCount: s.turns.length, source: 'cursor', sessionId: s.sessionId,
      build: () => buildGraphFromTurns(s.turns, s.sessionId, s.cwd),
      adopt: (subs) => adoptSubagentSessions(s.turns, subs),
    };
  }

  /** This file as a subagent's transcript, for its parent to adopt. */
  toSubagentSession(): SubagentSession | null {
    const s = this.finish();
    if (!s || s.turns.length === 0 || !s.subagent) return null;
    const first = s.turns[0];
    return { runner: 'cursor', sessionId: s.sessionId, firstQuestion: first.question, turns: s.turns, ...(s.cwd ? { cwd: s.cwd } : {}), ...(first.at ? { at: first.at } : {}) };
  }
}

function collectFromText(text: string, origin?: CursorOrigin): CursorSessionCollector {
  const c = new CursorSessionCollector(origin);
  for (const raw of text.split('\n')) c.feedLine(raw);
  return c;
}

/** Faithful projection: a transcript is one line of turns, in file order; the runs a turn
 *  delegated branch off it. */
export function buildGraphFromTurns(turns: RunnerTurn[], sessionId: string, cwd?: string): { nodes: ThoughtNode[]; edges: ThoughtEdge[] } {
  const origin = cwd ? { cwd } : {};
  const nodes: ThoughtNode[] = [];
  const edges: ThoughtEdge[] = [];
  let prev: ThoughtNode | null = null;
  for (const turn of turns) {
    const node = makeNode(turn.question || '(tool-only turn)', turn.response, prev === null);
    node.data.importSource = { runner: 'cursor', sessionId, itemIds: turn.itemIds, ...origin };
    node.data.source = { question: node.data.question, response: node.data.response };
    node.data.attachments = toolAttachments(turn);
    seedPlaque(node);
    nodes.push(node);
    if (prev) edges.push({ id: generateId(), source: prev.id, target: node.id, type: 'smoothstep' } as ThoughtEdge);
    attachSubagentBranches(node, turn, nodes, edges, 'cursor', sessionId, cwd);
    prev = node;
  }
  return { nodes: autoLayout(nodes, edges), edges };
}

/** Harvest: a short Cursor experiment session hangs off the node it was compiled from. */
export function cursorSessionAsBranch(
  text: string,
  anchorNode: { id: string; x: number; y: number },
  origin?: CursorOrigin,
): { nodes: ThoughtNode[]; edges: ThoughtEdge[]; turnCount: number } | null {
  const s = collectFromText(text, origin).finish();
  if (!s) return null;
  return turnsToBranch(s.turns, s.sessionId, 'cursor', anchorNode, s.cwd);
}

/** The importable-conversation wrapper the import modal / canonical router consumes. */
export function cursorSessionConversation(text: string, origin?: CursorOrigin): ImportableConversation | null {
  return collectFromText(text, origin).toConversation();
}
