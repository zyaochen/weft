import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRightLeft, Download, Upload, X } from 'lucide-react';
import { useStore } from '../store';
import { bootProjects, projectStorageKey, useProjects } from '../store/projects';
import { captureSource, hydrate, sourceIsCurrent, type LiveSource } from '../lib/live-graph';
import { startCanvasBridge, stopCanvasBridge, useCanvasBridge } from '../lib/canvas-bridge';
import { commitWorkspaceGraph, flushPendingWrites } from '../lib/persistence';
import { acceptWorkspace, createWorkspace, graphRevision, validateWorkspace, type WorkspaceBundle } from '../lib/graph-workspace';
import { canonicalStringify } from '../lib/context-bundle';
import { confirmIfSensitive } from '../lib/sensitive-scan';
import { downloadFile, exportActiveProjectJson, parseImportFile } from '../lib/export';
import { isViewerMode } from '../lib/viewer';
import { useT, t as ti, fmt } from '../i18n';
import { CANVAS_FILE_SUFFIX } from '../lib/legacy-names';
import { applyHostResult, createHandoff, getHandoffStatus, type HostHandoff, type HostResult } from '../lib/host-handoff';
import type { ThoughtNode } from '../types';
import './HostHandoffPanel.css';

type Source = LiveSource;
type Preview = { source: Source; bundle: HostHandoff; target: string; host: string };
type Status = { source: Source; value: ReturnType<typeof getHandoffStatus> };
type ChangeCounts = { added: number; removed: number; modified: number };
type WorkspacePreview = {
  source: Source; fileRevision: number; bundle: WorkspaceBundle; baseHash: string;
  nodes: ChangeCounts; edges: ChangeCounts;
};
function changeCounts(before: { id: string }[], after: { id: string }[]): ChangeCounts {
  const old = new Map(before.map(item => [item.id, canonicalStringify(item)]));
  const next = new Map(after.map(item => [item.id, canonicalStringify(item)]));
  return {
    added: [...next.keys()].filter(id => !old.has(id)).length,
    removed: [...old.keys()].filter(id => !next.has(id)).length,
    modified: [...next].filter(([id, value]) => old.has(id) && old.get(id) !== value).length,
  };
}

function isTarget(node: ThoughtNode): boolean {
  return !['note', 'file', 'link', 'frame'].includes(node.data.stepKind ?? '') && !node.data.archived;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function filename(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').trim() || 'canvas';
}

/** Dictionary copy marks inline code with backticks. */
function withCode(text: string) {
  return text.split('`').map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));
}

export default function HostHandoffPanel() {
  const t = useT();
  const nodes = useStore((s) => s.nodes);
  const edges = useStore((s) => s.edges);
  const events = useStore((s) => s.events);
  const selectedNodeId = useStore((s) => s.selectedNodeId);
  const activeId = useProjects((s) => s.activeId);
  const projects = useProjects((s) => s.projects);
  const switching = useProjects((s) => s.switching);
  const instantiatedFrom = projects.find((p) => p.id === activeId)?.instantiatedFrom;
  const projectName = projects.find((p) => p.id === activeId)?.name ?? 'canvas';
  const [open, setOpen] = useState(false);
  const bridge = useCanvasBridge();
  const [chosenTarget, setChosenTarget] = useState<{ projectId: string | null; id: string } | null>(null);
  const [host, setHost] = useState('codex');
  // A chain that passes through a stale answer is blocked by default: the
  // user must consciously re-allow it. The opt-in lives here (rather than
  // only in the CLI) so a stale mid-tree node never strands the canvas UI.
  const [staleConsent, setStaleConsent] = useState<{ projectId: string | null; target: string; host: string } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [workspacePreview, updateWorkspacePreview] = useState<WorkspacePreview | null>(null);
  // Subscriptions run synchronously, before React renders. Keep their pending
  // preview view current on every creation/clear, not in a later effect.
  const workspacePreviewRef = useRef<WorkspacePreview | null>(null);
  function setWorkspacePreview(value: WorkspacePreview | null) {
    workspacePreviewRef.current = value;
    updateWorkspacePreview(value);
  }
  // null until something happens: the idle hint then follows the language
  const [workspaceStatus, setWorkspaceStatus] = useState<string | null>(null);
  const [workspaceBackupKey, setWorkspaceBackupKey] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const busyRef = useRef(false);
  const fileRevision = useRef(0);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const targets = useMemo(() => nodes.filter(isTarget), [nodes]);
  const defaultTarget = targets.find((n) => n.id === selectedNodeId || n.selected)?.id ?? targets[0]?.id ?? '';
  const target = chosenTarget && chosenTarget.projectId === activeId && targets.some((n) => n.id === chosenTarget.id)
    ? chosenTarget.id : defaultTarget;
  const allowStale = staleConsent?.projectId === activeId && staleConsent?.target === target && staleConsent?.host === host;
  // consent covers one project, target and host; any change drops it (during render, not in an effect)
  const consentKey = `${activeId}\u0000${target}\u0000${host}`;
  const [consentFor, setConsentFor] = useState(consentKey);
  if (consentFor !== consentKey) { setConsentFor(consentKey); setStaleConsent(null); }
  const livePreview = preview && sourceIsCurrent(preview.source)
    && preview.target === target && preview.host === host && preview.bundle.allowStale === allowStale ? preview.bundle : null;
  const liveStatus = status && sourceIsCurrent(status.source) ? status.value : null;
  const liveWorkspacePreview = workspacePreview && sourceIsCurrent(workspacePreview.source)
    // eslint-disable-next-line react-hooks/refs -- store subscriptions bump the revision outside React; a stale preview must not render meanwhile
    && workspacePreview.fileRevision === fileRevision.current ? workspacePreview : null;
  const locked = busy !== null || switching;

  useEffect(() => {
    // Invalidate eagerly, including while the panel is closed. Undo must not
    // resurrect an old bundle merely by restoring an array reference.
    const invalidate = () => {
      fileRevision.current++; setStaleConsent(null); setPreview(null); setStatus(null); setError(null);
      if (workspacePreviewRef.current) {
        setWorkspacePreview(null);
        setWorkspaceStatus(ti('hostPanel.wsInvalidated'));
      }
    };
    const offGraph = useStore.subscribe((next, previous) => {
      if (next.nodes !== previous.nodes || next.edges !== previous.edges || next.events !== previous.events) invalidate();
    });
    const offProjects = useProjects.subscribe((next, previous) => {
      const current = next.projects.find((p) => p.id === next.activeId);
      const old = previous.projects.find((p) => p.id === previous.activeId);
      if (next.activeId !== previous.activeId || next.switching !== previous.switching
        || current?.name !== old?.name || current?.instantiatedFrom !== old?.instantiatedFrom) invalidate();
    });
    return () => { offGraph(); offProjects(); };
  }, []);

  useEffect(() => {
    if (!open || switching) return;
    let cancelled = false;
    const source = captureSource();
    void hydrate(source).then((graph) => {
      if (!cancelled && sourceIsCurrent(source)) setStatus({ source, value: getHandoffStatus(graph) });
    }).catch((err: unknown) => {
      if (!cancelled && sourceIsCurrent(source)) setError(messageOf(err));
    });
    return () => { cancelled = true; };
  }, [open, nodes, edges, events, instantiatedFrom, activeId, projectName, switching]);

  useEffect(() => {
    if (open) closeRef.current?.focus();
  }, [open]);

  function close() {
    setOpen(false);
    launcherRef.current?.focus();
  }

  async function run(label: string, action: () => Promise<void>) {
    if (busyRef.current || useProjects.getState().switching) return;
    busyRef.current = true;
    setBusy(label);
    setError(null);
    setNotice('');
    try { await action(); }
    catch (err) { setError(messageOf(err)); }
    finally { busyRef.current = false; setBusy(null); }
  }

  function assertCurrent(source: Source, revision: number) {
    if (!sourceIsCurrent(source) || revision !== fileRevision.current) {
      throw new Error(ti('hostPanel.errStale'));
    }
  }

  async function workspaceAction(label: string, action: () => Promise<void>) {
    await run(label, async () => {
      try {
        if (isViewerMode) throw new Error(ti('hostPanel.errViewerWorkspace'));
        await action();
      } catch (error) {
        setWorkspacePreview(null);
        const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
        setWorkspaceStatus(`${code ? `${code}: ` : ''}${messageOf(error)}`);
        throw error;
      }
    });
  }

  async function exportWorkspace() {
    await workspaceAction(ti('hostPanel.wsExporting'), async () => {
      const source = captureSource();
      const revision = fileRevision.current;
      if (!source.projectId) throw new Error(ti('hostPanel.errOpenProject'));
      const graph = await hydrate(source);
      assertCurrent(source, revision);
      // Scan the hydrated snapshot that actually leaves the device, including
      // vaulted attachment text. A cancelled confirmation never downloads.
      if (!await confirmIfSensitive(graph.nodes)) {
        setWorkspaceStatus(ti('hostPanel.wsExportCancelled')); return;
      }
      assertCurrent(source, revision);
      const bundle = await createWorkspace(graph);
      assertCurrent(source, revision);
      downloadFile(`${filename(source.name)}.workspace.json`, JSON.stringify(bundle, null, 2), 'application/json');
      setWorkspaceStatus(ti('hostPanel.wsExported'));
    });
  }

  async function importWorkspace(file: File) {
    if (busyRef.current) return;
    setWorkspacePreview(null);
    fileRevision.current++;
    await workspaceAction(ti('hostPanel.wsValidating'), async () => {
      if (file.size > 32 * 1024 * 1024) throw new Error(`TOO_LARGE: ${ti('hostPanel.errTooLarge')}`);
      if (!/\.workspace\.json$/i.test(file.name)) throw new Error(ti('hostPanel.errPickWorkspace'));
      const source = captureSource();
      const revision = fileRevision.current;
      if (!source.projectId) throw new Error(ti('hostPanel.errOpenOwnerProject'));
      const raw: unknown = JSON.parse(await file.text());
      await validateWorkspace(raw);
      const bundle = raw as WorkspaceBundle;
      const current = await hydrate(source);
      assertCurrent(source, revision);
      // Validate before accepting, and preview only a same-project exact base.
      // ALREADY_APPLIED returns here without flushing or writing any graph.
      const next = await acceptWorkspace(current, bundle);
      const normalizedCurrent = (await createWorkspace(current)).graph;
      const baseHash = await graphRevision(current);
      assertCurrent(source, revision);
      setWorkspacePreview({ source, fileRevision: revision, bundle, baseHash,
        nodes: changeCounts(normalizedCurrent.nodes, next.nodes), edges: changeCounts(normalizedCurrent.edges, next.edges) });
      setWorkspaceStatus(fmt(ti('hostPanel.wsValidated'), { revision: bundle.revision }));
    });
  }

  async function applyWorkspace() {
    await workspaceAction(ti('hostPanel.wsApplying'), async () => {
      const preview = workspacePreview;
      if (!preview || !sourceIsCurrent(preview.source) || preview.fileRevision !== fileRevision.current) {
        throw new Error(`SYNC_CONFLICT: ${ti('hostPanel.errPreviewGone')}`);
      }
      const source = preview.source;
      const isCurrent = () => sourceIsCurrent(source) && preview.fileRevision === fileRevision.current;
      const current = await hydrate(source);
      if (await graphRevision(current) !== preview.baseHash || !isCurrent()) {
        throw new Error(`SYNC_CONFLICT: ${ti('hostPanel.errGraphOrAttachmentChanged')}`);
      }
      await validateWorkspace(preview.bundle);
      const next = await acceptWorkspace(current, preview.bundle);
      if (!isCurrent()) throw new Error(`SYNC_CONFLICT: ${ti('hostPanel.errGraphChanged')}`);
      const backupKey = await commitWorkspaceGraph({
        name: projectStorageKey(source.projectId!), graph: next, originalGraph: current, isCurrent,
        watch: (abort) => {
          // Ordinary zustand setState does not honor navigator.locks. Watch
          // graph edits and project changes throughout the short IDB commit.
          const offGraph = useStore.subscribe(() => { if (!isCurrent()) abort(); });
          const offProjects = useProjects.subscribe(() => { if (!isCurrent()) abort(); });
          return () => { offGraph(); offProjects(); };
        },
        publish: () => {
          // Consume the pending preview before publication; later ReactFlow
          // measurements still invalidate sources, never the completed status.
          setWorkspacePreview(null);
          useStore.getState().pushHistory();
          useStore.setState({ nodes: next.nodes, edges: next.edges, selectedNodeId: null, selectedNodeIds: [] });
          // The existing delayed watcher sees these same fingerprints and
          // returns without requesting a judge. No model is started here.
          useStore.getState().recomputeStaleness(false);
        },
      });
      setWorkspacePreview(null);
      fileRevision.current++;
      setWorkspaceBackupKey(backupKey);
      setWorkspaceStatus(fmt(ti('hostPanel.wsApplied'), { revision: preview.bundle.revision, id: source.projectId! }));
    });
  }

  async function importGraph(file: File) {
    setPreview(null);
    setStatus(null);
    fileRevision.current++;
    await run(ti('hostPanel.importingGraph'), async () => {
      if (isViewerMode) throw new Error(ti('hostPanel.errViewerImport'));
      if (!CANVAS_FILE_SUFFIX.test(file.name)) throw new Error(ti('hostPanel.errPickGraph'));
      const raw: unknown = JSON.parse(await file.text());
      if (!raw || typeof raw !== 'object' || !('nodes' in raw) || !Array.isArray(raw.nodes)
        || !('edges' in raw) || !Array.isArray(raw.edges) || ('format' in raw) || ('kind' in raw)) {
        throw new Error(ti('hostPanel.errNotNative'));
      }
      // Wait for initial hydration so it cannot overwrite a first import.
      await bootProjects();
      if (useProjects.getState().switching) throw new Error(ti('hostPanel.errSwitching'));
      const result = await parseImportFile(file);
      if (result.kind !== 'own' || !result.ok) throw new Error(ti('hostPanel.errGraphNotImported'));
      setChosenTarget(null);
      setNotice(fmt(ti('hostPanel.graphImported'), { name: file.name }));
    });
  }

  async function compile() {
    setPreview(null);
    await run(ti('hostPanel.compiling'), async () => {
      const source = captureSource();
      const revision = fileRevision.current;
      if (!target || !source.nodes.some((n) => n.id === target && isTarget(n))) throw new Error(ti('hostPanel.errPickTarget'));
      const graph = await hydrate(source);
      assertCurrent(source, revision);
      const bundle = await createHandoff(graph, target, { host, allowStale });
      assertCurrent(source, revision);
      setPreview({ source, bundle, target, host });
      setStatus({ source, value: getHandoffStatus(graph) });
      setNotice(ti('hostPanel.compiled'));
    });
  }

  async function importResult(file: File) {
    setPreview(null);
    fileRevision.current++;
    await run(ti('hostPanel.validatingResult'), async () => {
      if (isViewerMode) throw new Error(ti('hostPanel.errViewerResult'));
      if (!/\.host-result\.json$/i.test(file.name)) throw new Error(ti('hostPanel.errPickResult'));
      const source = captureSource();
      const revision = fileRevision.current;
      if (!source.projectId) throw new Error(ti('hostPanel.errNeedProject'));
      const result = JSON.parse(await file.text()) as HostResult;
      const graph = await hydrate(source);
      assertCurrent(source, revision);
      const next = await applyHostResult(graph, result);
      assertCurrent(source, revision);
      useStore.getState().pushHistory();
      useStore.setState({ nodes: next.nodes });
      useStore.getState().recomputeStaleness(false);
      await flushPendingWrites();
      setNotice(fmt(ti('hostPanel.resultApplied'), { name: file.name, id: source.projectId }));
    });
  }

  return (
    <div className="host-handoff-root" onKeyDown={(event) => {
      // Keep canvas shortcuts from deleting/editing nodes while using the panel.
      event.stopPropagation();
      if (event.key === 'Escape' && open) { event.preventDefault(); close(); }
    }}>
      <button ref={launcherRef} type="button" className="host-handoff-launcher" aria-label={t('hostPanel.open')}
        aria-expanded={open} aria-controls="host-handoff-panel" data-testid="host-handoff-open"
        onClick={() => open ? close() : setOpen(true)}>
        <ArrowRightLeft size={16} strokeWidth={1.75} aria-hidden="true" />{t('hostPanel.title')}
        {bridge.state === 'on' && <span className="host-handoff-live-dot" data-testid="canvas-bridge-dot" title={t('hostPanel.liveDot')} />}
      </button>
      {open && <aside id="host-handoff-panel" className="host-handoff-panel" aria-labelledby="host-handoff-title" data-testid="host-handoff-panel">
        <header className="host-handoff-header">
          <h2 id="host-handoff-title">{t('hostPanel.title')}</h2>
          <button ref={closeRef} type="button" className="host-handoff-close" aria-label={t('hostPanel.close')}
            data-testid="host-handoff-close" onClick={close}>
            <X size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </header>
        <div className="host-handoff-body">
          <p className="host-handoff-boundary">{t('hostPanel.boundary')}</p>
          <p className="host-handoff-muted">{t('hostPanel.noModel')}</p>
          {isViewerMode && <p className="host-handoff-muted">{t('hostPanel.viewer')}</p>}
          <section aria-label={t('hostPanel.bridgeTitle')} className="canvas-bridge-section">
            <h3>{t('hostPanel.bridgeTitle')}</h3>
            <label className="host-handoff-check">
              <input type="checkbox" data-testid="canvas-bridge-toggle" checked={bridge.state !== 'off'} disabled={isViewerMode}
                onChange={(event) => event.target.checked ? startCanvasBridge() : stopCanvasBridge()} />
              {t('hostPanel.bridgeToggle')}
            </label>
            <p className="host-handoff-muted">{withCode(t('hostPanel.bridgeHelp'))}</p>
            <p className="workspace-status" data-testid="canvas-bridge-status" data-state={bridge.state} role="status" aria-live="polite">
              {bridge.state === 'off' ? t('hostPanel.bridgeOff') : bridge.state === 'connecting' ? t('hostPanel.bridgeConnecting') : bridge.state === 'on' ? t('hostPanel.bridgeOn') : bridge.error}
            </p>
            {bridge.activity.length > 0 && <ul className="canvas-bridge-activity" data-testid="canvas-bridge-activity">
              {bridge.activity.slice(0, 6).map((a, i) => <li key={i} className={a.ok ? '' : 'is-error'}>
                {new Date(a.at).toLocaleTimeString()} · {a.kind} · {a.summary}
              </li>)}
            </ul>}
          </section>
          <section aria-label={t('hostPanel.graphTitle')}>
            <h3>{t('hostPanel.graphTitle')}</h3>
            <p>{activeId ? projectName : t('hostPanel.noProject')}</p>
            {activeId && <p className="host-handoff-id">{fmt(t('hostPanel.projectId'), { id: activeId })}</p>}
            <label className="host-handoff-file"><Upload size={14} aria-hidden="true" />{t('hostPanel.importGraph')}
              <input type="file" accept=".weft.json,application/json" aria-label={t('hostPanel.importGraphAria')}
                data-testid="host-handoff-import-graph" disabled={locked || isViewerMode}
                onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void importGraph(file); }} />
            </label>
            <button type="button" className="host-handoff-button" disabled={locked || !activeId || isViewerMode}
              aria-label={t('hostPanel.exportGraphAria')} data-testid="host-handoff-export-graph"
              onClick={() => void run(ti('hostPanel.exportingGraph'), () => exportActiveProjectJson())}>
              <Download size={14} aria-hidden="true" />{t('hostPanel.exportGraph')}
            </button>
          </section>
          <section aria-label={t('hostPanel.wsTitle')} className="workspace-section">
            <h3>{t('hostPanel.wsTitle')}</h3>
            <p className="host-handoff-muted">{t('hostPanel.wsFlow')}</p>
            <p className="host-handoff-muted">{t('hostPanel.wsSensitive')}</p>
            <button type="button" className="host-handoff-button" data-testid="workspace-export"
              disabled={locked || !activeId || isViewerMode} onClick={() => void exportWorkspace()}>
              <Download size={14} aria-hidden="true" />{t('hostPanel.wsExport')}
            </button>
            <label className="host-handoff-file"><Upload size={14} aria-hidden="true" />{t('hostPanel.wsImport')}
              <input type="file" accept=".workspace.json,application/json" aria-label={t('hostPanel.wsImport')}
                data-testid="workspace-import" disabled={locked || !activeId || isViewerMode}
                onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void importWorkspace(file); }} />
            </label>
            {liveWorkspacePreview && <div className="workspace-preview" data-testid="workspace-preview">
              <dl>
                <dt>revision</dt><dd>{liveWorkspacePreview.bundle.revision}</dd>
                <dt>{t('hostPanel.projectIdTerm')}</dt><dd>{liveWorkspacePreview.bundle.projectId}</dd>
                <dt>{t('hostPanel.nodeChanges')}</dt><dd>{liveWorkspacePreview.nodes.added} / {liveWorkspacePreview.nodes.removed} / {liveWorkspacePreview.nodes.modified}</dd>
                <dt>{t('hostPanel.edgeChanges')}</dt><dd>{liveWorkspacePreview.edges.added} / {liveWorkspacePreview.edges.removed} / {liveWorkspacePreview.edges.modified}</dd>
              </dl>
              <p className="host-handoff-muted">{t('hostPanel.wsBaseline')}</p>
              <button type="button" className="host-handoff-button host-handoff-primary" data-testid="workspace-apply"
                disabled={locked || isViewerMode} onClick={() => void applyWorkspace()}>{t('hostPanel.wsApply')}</button>
            </div>}
            <p className="workspace-status" data-testid="workspace-status" role="status" aria-live="polite">{workspaceStatus ?? t('hostPanel.wsIdle')}</p>
            <p className="host-handoff-muted">{t('hostPanel.wsBackupWhere')}</p>
            {workspaceBackupKey && <p className="host-handoff-id">{fmt(t('hostPanel.wsBackupKey'), { key: workspaceBackupKey })}</p>}
          </section>
          <section aria-label={t('hostPanel.compileAria')}>
            <h3>{t('hostPanel.compileTitle')}</h3>
            <label className="host-handoff-field">{t('hostPanel.target')}
              <select aria-label={t('hostPanel.targetAria')} data-testid="host-handoff-target" value={target} disabled={locked || !targets.length}
                onChange={(event) => { setChosenTarget({ projectId: activeId, id: event.target.value }); setPreview(null); setError(null); setNotice(''); }}>
                {!targets.length && <option value="">{t('hostPanel.noTargets')}</option>}
                {targets.map((node) => <option key={node.id} value={node.id}>{(node.data.question || node.data.instruction || t('hostPanel.unnamed')).slice(0, 55)} · {node.id}</option>)}
              </select>
            </label>
            <label className="host-handoff-field">{t('hostPanel.host')}
              <select aria-label={t('hostPanel.host')} data-testid="host-handoff-host" value={host} disabled={locked}
                onChange={(event) => { setHost(event.target.value); setPreview(null); setError(null); setNotice(''); }}>
                <option value="codex">codex</option><option value="claude-code">claude-code</option><option value="dsh">dsh</option>
              </select>
            </label>
            <label className="host-handoff-check" data-testid="host-handoff-allow-stale">
              <input type="checkbox" checked={allowStale} disabled={locked}
                onChange={(event) => { setStaleConsent(event.target.checked ? { projectId: activeId, target, host } : null); setPreview(null); setError(null); setNotice(''); }} />
              {t('hostPanel.allowStale')}
            </label>
            <button type="button" className="host-handoff-button host-handoff-primary" disabled={locked || !target}
              data-testid="host-handoff-compile" onClick={() => void compile()}>{t('hostPanel.compileTitle')}</button>
            {livePreview && <div className="host-handoff-preview" data-testid="host-handoff-preview">
              <dl>
                <dt>{t('hostPanel.handoffId')}</dt><dd>{livePreview.id}</dd>
                <dt>{t('hostPanel.target')}</dt><dd>{livePreview.target}</dd>
                <dt>contextHash</dt><dd data-testid="host-handoff-context-hash">{livePreview.contextHash}</dd>
                <dt>{t('hostPanel.imageCount')}</dt><dd>{livePreview.images.length}</dd>
                <dt>{t('hostPanel.isolation')}</dt><dd>{t('hostPanel.isolationUnverified')}</dd>
              </dl>
              <h4>warnings</h4>
              {livePreview.warnings.length ? <ul>{livePreview.warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul> : <p>{t('hostPanel.noWarnings')}</p>}
              <h4>{t('hostPanel.messagesTitle')}</h4>
              {livePreview.messages.map((message, i) => <div key={i} className="host-handoff-message">
                <h5>{i + 1}. {message.role}</h5><pre>{message.content}</pre>
              </div>)}
              <p className="host-handoff-muted">{t('hostPanel.trustedHost')}</p>
              <button type="button" className="host-handoff-button" disabled={locked} data-testid="host-handoff-download"
                onClick={() => void run(ti('hostPanel.downloading'), async () => {
                  if (!preview || !sourceIsCurrent(preview.source)) throw new Error(ti('hostPanel.errRecompile'));
                  downloadFile(`${filename(projectName)}.handoff.json`, JSON.stringify(livePreview, null, 2), 'application/json');
                })}><Download size={14} aria-hidden="true" />{t('hostPanel.download')}</button>
            </div>}
          </section>
          <section aria-label={t('hostPanel.resultTitle')}>
            <h3>{t('hostPanel.resultTitle')}</h3>
            <p className="host-handoff-muted">{t('hostPanel.resultOnlyCurrent')}</p>
            <p className="host-handoff-muted">{t('hostPanel.resultNoJudge')}</p>
            <label className="host-handoff-file"><Upload size={14} aria-hidden="true" />{t('hostPanel.importResult')}
              <input type="file" accept=".host-result.json,application/json" aria-label={t('hostPanel.importResultAria')}
                data-testid="host-handoff-import-result" disabled={locked || !activeId || isViewerMode}
                onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void importResult(file); }} />
            </label>
          </section>
          <section aria-label={t('hostPanel.statusAria')} data-testid="host-handoff-status">
            <h3>{t('hostPanel.statusTitle')}</h3>
            <p className="host-handoff-muted">{t('hostPanel.statusHelp')}</p>
            {liveStatus ? <dl>
              <dt>{t('hostPanel.stStale')}</dt><dd>{liveStatus.stale.length ? liveStatus.stale.join('\n') : t('hostPanel.none')}</dd>
              <dt>{t('hostPanel.stUnknown')}</dt><dd>{liveStatus.unknown.length ? liveStatus.unknown.join('\n') : t('hostPanel.none')}</dd>
              <dt>{t('hostPanel.stPlan')}</dt><dd>{liveStatus.plan.length ? liveStatus.plan.join(' → ') : t('hostPanel.none')}</dd>
              <dt>{t('hostPanel.stBlocked')}</dt><dd>{liveStatus.blocked.length ? liveStatus.blocked.join('\n') : t('hostPanel.none')}</dd>
              <dt>{t('hostPanel.stReplay')}</dt><dd>{liveStatus.replay.length ? liveStatus.replay.join('\n') : t('hostPanel.none')}</dd>
            </dl> : <p>{t('hostPanel.noStatus')}</p>}
          </section>
          <div aria-live="polite" role="status" className="host-handoff-notice">{busy || notice}</div>
          {error && <div role="alert" className="host-handoff-error" data-testid="host-handoff-error">{error}</div>}
        </div>
      </aside>}
    </div>
  );
}
