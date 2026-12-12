// What a Cursor agent transcript does not say about itself, read off where it
// sits — and the two questions every reader asks of a line: is this a
// transcript message, and what did the user actually type. No imports, so
// the atlas's card scan and the CLI can use it without the graph builder.
//
// Layout: <root>/<project>/agent-transcripts/<id>/<id>.jsonl, subagents in
// <id>/subagents/<child id>.jsonl, and — once the workspace was trusted —
// <project>/.workspace-trusted naming the workspace path. <project> is that
// path with every non-alphanumeric character turned into `-`.

/** A transcript line that is a message: a role, a content list, and no `type`. */
export function isCursorMessage(l: unknown): boolean {
  if (!l || typeof l !== 'object') return false;
  const o = l as { type?: unknown; role?: unknown; message?: unknown };
  return o.type === undefined && (o.role === 'user' || o.role === 'assistant') && !!o.message && typeof o.message === 'object';
}

/** What a transcript's place on disk says about it. */
export interface CursorOrigin {
  /** the file name without `.jsonl` — the only name a transcript has */
  sessionId?: string;
  /** the project folder's name (the encoded workspace path) */
  projectSlug?: string;
  /** the workspace, when the caller already knows it */
  cwd?: string;
  /** a file under `<parent id>/subagents/` */
  subagent?: boolean;
  parentSessionId?: string;
}

const segmentsOf = (file: string): string[] => file.replace(/\\/g, '/').split('/').filter(Boolean);

/** Read a transcript's identity off its path (absolute, or relative to a session root). */
export function cursorOriginOf(file: string): CursorOrigin {
  const seg = segmentsOf(file);
  const name = seg[seg.length - 1] ?? '';
  if (!name.endsWith('.jsonl')) return {};
  const out: CursorOrigin = { sessionId: name.slice(0, -'.jsonl'.length) };
  const at = seg.lastIndexOf('agent-transcripts');
  if (at > 0) out.projectSlug = seg[at - 1];
  if (seg[seg.length - 2] === 'subagents' && seg.length - 3 > at) {
    out.subagent = true;
    out.parentSessionId = seg[seg.length - 3];
  }
  return out;
}

/** Where the project folder of a transcript keeps the workspace it was opened for, relative to
 *  the same base as `file`; null when the path is not laid out as a project folder. */
export function cursorTrustFile(file: string): string | null {
  const norm = file.replace(/\\/g, '/');
  const at = norm.lastIndexOf('/agent-transcripts/');
  return at > 0 ? `${norm.slice(0, at)}/.workspace-trusted` : null;
}

/** The workspace a `.workspace-trusted` file names. */
export function cursorTrustedWorkspace(text: string): string | null {
  try {
    const o = JSON.parse(text) as { workspacePath?: unknown };
    return typeof o.workspacePath === 'string' && o.workspacePath ? o.workspacePath : null;
  } catch { return null; }
}

/** A path the way a project folder is named after it. Runs of `-` compare as one. */
export const cursorSlugOf = (p: string): string => p.replace(/[^A-Za-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');

/** The workspace, from paths the transcript's own tool calls named: the prefix that encodes to
 *  the project folder's name. A path outside the workspace encodes to something else and says nothing. */
export function cursorWorkspaceFromPaths(slug: string, paths: Iterable<string>): string | null {
  const want = cursorSlugOf(slug);
  if (!want) return null;
  for (const raw of paths) {
    const p = raw.replace(/\\/g, '/');
    if (!p.startsWith('/')) continue;
    for (let cut = p.indexOf('/', 1); ; cut = p.indexOf('/', cut + 1)) {
      const prefix = cut < 0 ? p : p.slice(0, cut);
      const got = cursorSlugOf(prefix);
      if (got === want) return prefix;
      if (cut < 0 || got.length > want.length) break;
    }
  }
  return null;
}

// what the client sends in the user's name after an interrupted response
const INTERRUPTED = 'Your previous response was interrupted. Continue from where you left off.';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `Wednesday, Sep 30, 2026, 9:08 PM (UTC+8)` → ISO. Minutes are all the transcript keeps. */
function stampToIso(stamp: string): string | undefined {
  const m = /([A-Z][a-z]{2})[a-z]* (\d{1,2}), (\d{4}), (\d{1,2}):(\d{2})\s*([AP]M)\s*\(UTC(?:([+-])(\d{1,2})(?::(\d{2}))?)?\)/.exec(stamp);
  if (!m) return undefined;
  const month = MONTHS.indexOf(m[1]);
  if (month < 0) return undefined;
  const hour = (Number(m[4]) % 12) + (m[6] === 'PM' ? 12 : 0);
  const offset = (m[7] === '-' ? -1 : 1) * (Number(m[8] ?? 0) * 60 + Number(m[9] ?? 0));
  const ms = Date.UTC(Number(m[3]), month, Number(m[2]), hour, Number(m[5])) - offset * 60000;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

/** The user's own words in a user line, and when the client stamped it. Without a `<user_query>`
 *  the wrappers are peeled off and whatever is left is the question — usually nothing, and
 *  nothing is what the client's own "continue" counts as. */
export function cursorQuestionOf(text: string): { question: string; at?: string } {
  const stamp = /<timestamp>([\s\S]*?)<\/timestamp>/.exec(text);
  const at = stamp ? stampToIso(stamp[1]) : undefined;
  const query = /<user_query>([\s\S]*)<\/user_query>/.exec(text);
  const question = (query ? query[1] : text.replace(/<([a-z_]+)>[\s\S]*?<\/\1>/g, '').replace(/^\[Image\]\s*$/gm, '')).trim();
  return { question: question === INTERRUPTED ? '' : question, ...(at ? { at } : {}) };
}
