import type { RunnerTool } from '../adapters/shared';

// Line-level provenance: which lines one write or edit call put into a
// file, read off the call exactly as the runner recorded it. Pure; the
// caller decides which observed path is the file in question (paths are
// canonicalised on the CLI side, not here).

const PATCH_FILE = /^\*\*\* (Add|Update|Delete) File: (.+)$/;
const OLD = '--- old\n';
const NEW = '\n+++ new\n';
// what clipText leaves at the end of a call it cut
const CLIPPED = /\n…\[truncated, \d+ chars total\]$/;

/** The adapter kept only the head of this call. */
export const callClipped = (tool: RunnerTool): boolean => CLIPPED.test(tool.call);

/** The lines the call wrote into the file `same` recognises: a Write's
 *  whole body, an Edit's new text minus the lines its old text already
 *  had, a patch's `+` lines under that file's header. Null when the call
 *  did not write to that file. A call the adapter clipped yields only the
 *  whole lines that survived. */
export function writtenLines(tool: RunnerTool, same: (observedPath: string) => boolean): string[] | null {
  if (tool.op !== 'write' && tool.op !== 'edit') return null;
  if (!callClipped(tool)) return linesOf(tool.call, tool, same);
  // the last line before the cut may be half a line
  return linesOf(tool.call.replace(CLIPPED, ''), tool, same)?.slice(0, -1) ?? null;
}

function linesOf(call: string, tool: RunnerTool, same: (observedPath: string) => boolean): string[] | null {
  if (tool.op === 'edit' && /^\*\*\* Begin Patch/m.test(call)) {
    let on = false;
    let named = false;
    const out: string[] = [];
    for (const l of call.split('\n')) {
      const h = l.match(PATCH_FILE);
      if (h) { on = h[1] !== 'Delete' && same(h[2].trim()); named ||= on; continue; }
      if (on && l.startsWith('+')) out.push(l.slice(1));
    }
    return named ? out : null;
  }
  if (!(tool.paths ?? []).some(same)) return null;
  if (tool.op === 'write') return call.replace(/^[^\n]*\n\n?/, '').split('\n');
  // one `path\n--- old\n…\n+++ new\n…` block, or several joined by a blank
  // line under the same header (a batched edit)
  const header = call.split('\n', 1)[0];
  const rest = call.slice(header.length + 1);
  if (!rest.startsWith(OLD)) return [];
  const out: string[] = [];
  for (const block of rest.slice(OLD.length).split(`\n\n${header}\n${OLD}`)) {
    const cut = block.indexOf(NEW);
    // no marker: the call was clipped inside its old text
    if (cut < 0) continue;
    const had = new Set(block.slice(0, cut).split('\n'));
    for (const l of block.slice(cut + NEW.length).split('\n')) if (!had.has(l)) out.push(l);
  }
  return out;
}

/** How a line is compared: its text without indentation or trailing space. */
export const lineKey = (line: string): string => line.trim();

/** A line too common to pin on one turn: fewer than three letters or
 *  digits (blank, `}`, `);`), or a bare keyword of that kind. */
export function isGenericLine(line: string): boolean {
  const k = lineKey(line);
  return k.replace(/[^\p{L}\p{N}]/gu, '').length < 3
    || /^[\s})\]]*(else|end|fi|done|esac|try|finally|do|then|return|break|continue|pass)\b[\s{};:]*$/.test(k);
}
