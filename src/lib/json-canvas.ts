import { frameRect, isFrameNode } from './frames';
import type { ThoughtNode, ThoughtEdge } from '../types';

// JSON Canvas 1.0 (jsoncanvas.org) export: the canvas as one self-contained
// .canvas file that any editor of the open format lays out the way it lies
// here. Every node is a text card carrying its own words (no file nodes: their
// paths only resolve inside one particular vault), a link material is a link
// card, a frame is a group, a wire is an arrow.
//
// Pure, and free of the store and the UI strings, so it runs under node
// (scripts/test-json-canvas.mjs); the download lives in export.ts.

type Side = 'top' | 'right' | 'bottom' | 'left';
type Box = { id: string; x: number; y: number; width: number; height: number; color?: string };
export type JsonCanvasNode =
  | (Box & { type: 'text'; text: string })
  | (Box & { type: 'link'; url: string })
  | (Box & { type: 'group'; label?: string });
export interface JsonCanvasEdge { id: string; fromNode: string; fromSide: Side; toNode: string; toSide: Side; toEnd: 'arrow' }
export interface JsonCanvas { nodes: JsonCanvasNode[]; edges: JsonCanvasEdge[] }

// the format's preset colours: 1 red · 2 orange · 3 yellow · 4 green · 5 cyan · 6 purple
const FRAME_PRESET: Record<string, string> = { violet: '6', amber: '3', green: '4', sky: '5', rose: '1' };

/** The card's default footprint, for a node React Flow has not measured yet. */
const CARD = { width: 520, height: 220 };

function box(n: ThoughtNode): Box {
  return {
    id: n.id,
    x: Math.round(n.position.x),
    y: Math.round(n.position.y),
    width: Math.round(n.measured?.width ?? n.width ?? CARD.width),
    height: Math.round(n.measured?.height ?? n.height ?? CARD.height),
  };
}

function cardText(n: ThoughtNode, attachmentsLabel: string): string {
  const d = n.data;
  const names = (d.attachments ?? []).map((a) => a.name);
  const attached = names.length ? [`> ${attachmentsLabel} ${names.join(', ')}`] : [];
  const kind = d.stepKind;
  if (kind === 'note' || kind === 'file' || kind === 'link') {
    return [d.linkTitle ?? '', d.question, ...attached].filter(Boolean).join('\n\n');
  }
  const asked = d.question.split('\n').map((l) => `> ${l}`).join('\n');
  return [...attached, ...(d.question ? [asked] : []), d.response].filter(Boolean).join('\n\n');
}

export function buildJsonCanvas(nodes: ThoughtNode[], edges: ThoughtEdge[], attachmentsLabel = 'Attachments:'): JsonCanvas {
  // the array is the z-order, bottom first: frames under their members, the
  // larger frame under the one nested in it
  const area = (n: ThoughtNode) => { const r = frameRect(n); return r.width * r.height; };
  const frames = nodes.filter(isFrameNode).sort((a, b) => area(b) - area(a));
  const cards = nodes.filter((n) => !isFrameNode(n));

  const out: JsonCanvasNode[] = [];
  for (const f of frames) {
    const color = FRAME_PRESET[f.data.frameColor ?? ''];
    out.push({ ...box(f), type: 'group', ...(f.data.question ? { label: f.data.question } : {}), ...(color ? { color } : {}) });
  }
  for (const n of cards) {
    if (n.data.stepKind === 'link' && n.data.linkUrl) out.push({ ...box(n), type: 'link', url: n.data.linkUrl });
    else out.push({ ...box(n), type: 'text', text: cardText(n, attachmentsLabel) });
  }

  const ids = new Set(out.map((n) => n.id));
  const wires: JsonCanvasEdge[] = edges
    .filter((e) => ids.has(e.source) && ids.has(e.target))
    .map((e) => ({
      id: e.id,
      fromNode: e.source,
      fromSide: e.sourceHandle === 'branch' ? 'right' : 'bottom',
      toNode: e.target,
      toSide: e.targetHandle === 'left' ? 'left' : 'top',
      toEnd: 'arrow',
    }));
  return { nodes: out, edges: wires };
}
