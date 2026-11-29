import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import {
  Activity,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { t as rawT, useI18n, type ResolvedLocale } from '../i18n';
import { formatTime } from '../i18n/format';
import {
  acpLocalSessionMessages,
  type AcpAgentPreset,
  type AcpAgentProfile,
  type AcpDiscoveredCandidate,
  type DiscoveredLocalSession,
  type LocalSessionMessage,
} from '../platform/desktopCommands';
import {
  ACP_PRESET_TEMPLATES,
  useAcpAgents,
} from '../stores/acpAgents';
import { toast } from '../stores/toast';

export function resolveTransportKind(preset: string, args: string[]): 'bridge' | 'native' {
  if (args.some((a) => a.startsWith('--rocketx-acp-bridge='))) {
    return 'bridge';
  }
  const tpl = ACP_PRESET_TEMPLATES.find((t) => t.preset === preset);
  if (tpl?.args.some((a) => a.startsWith('--rocketx-acp-bridge='))) {
    return 'bridge';
  }
  return 'native';
}

export function formatSessionTime(ts: number, locale: ResolvedLocale): string {
  if (!Number.isFinite(ts)) return '';
  try {
    return formatTime(
      ts,
      {
        hour: '2-digit',
        minute: '2-digit',
      },
      locale,
    );
  } catch {
    return '';
  }
}

export function providerDisplayLabel(provider: string): string {
  switch (provider.toLowerCase()) {
    case 'antigravity':
      return 'Antigravity';
    case 'codex':
      return 'Codex';
    case 'claude':
      return 'Claude Code';
    default:
      return provider;
  }
}

export function basenameOfPath(p: string, tFn: typeof rawT = rawT): string {
  const clean = p.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!clean) return tFn('agent.kanban.unknownWorkspace');
  const parts = clean.split('/');
  return parts[parts.length - 1] || clean;
}

export interface AcpExecutorManagerDrawerProps {
  panelRef: RefObject<HTMLElement>;
  launchAgentId: string;
  externalLocalSessions: DiscoveredLocalSession[];
  unadoptedCount: number;
  adoptingAll: boolean;
  resumingLocalId: string | null;
  presetRequest: { preset: AcpAgentPreset; seq: number } | null;
  onSelectAgent: (agentId: string) => void;
  onAdoptAll: () => Promise<void>;
  onResumeDiscoveredSession: (item: DiscoveredLocalSession, handoffConfirmed: boolean) => Promise<void>;
  onActionNotice: (notice: string | null) => void;
  onClose: () => void;
}

export default function AcpExecutorManagerDrawer({
  panelRef,
  launchAgentId,
  externalLocalSessions,
  unadoptedCount,
  adoptingAll,
  resumingLocalId,
  presetRequest,
  onSelectAgent,
  onAdoptAll,
  onResumeDiscoveredSession,
  onActionNotice,
  onClose,
}: AcpExecutorManagerDrawerProps) {
  const { t, locale } = useI18n();
  const agents = useAcpAgents((s) => s.agents);
  const discovered = useAcpAgents((s) => s.discovered);
  const probes = useAcpAgents((s) => s.probes);
  const loading = useAcpAgents((s) => s.loading);
  const discovering = useAcpAgents((s) => s.discovering);
  const discoveringLocalSessions = useAcpAgents((s) => s.discoveringLocalSessions);
  const discoverLocalAgents = useAcpAgents((s) => s.discoverLocalAgents);
  const discoverLocalSessions = useAcpAgents((s) => s.discoverLocalSessions);
  const upsertAgent = useAcpAgents((s) => s.upsertAgent);
  const removeAgent = useAcpAgents((s) => s.removeAgent);
  const probeAgent = useAcpAgents((s) => s.probeAgent);

  const [showProfileEditor, setShowProfileEditor] = useState(false);
  const [editingAgentId, setEditingAgentId] = useState<string | null>(null);
  const [formName, setFormName] = useState('');
  const [formPreset, setFormPreset] = useState<AcpAgentPreset>('codex-acp');
  const [formCommand, setFormCommand] = useState('');
  const [formArgs, setFormArgs] = useState('');
  const [formCwd, setFormCwd] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [formAutoApprove, setFormAutoApprove] = useState(true);
  const [savingProfile, setSavingProfile] = useState(false);

  const [nativePreview, setNativePreview] = useState<{
    item: DiscoveredLocalSession;
    messages: LocalSessionMessage[];
    loading: boolean;
    error: string | null;
  } | null>(null);
  const [nativeStoppedConfirmed, setNativeStoppedConfirmed] = useState(false);
  const appliedPresetSeqRef = useRef<number | null>(null);

  const applyPresetTemplate = useCallback((preset: AcpAgentPreset) => {
    const tpl = ACP_PRESET_TEMPLATES.find((item) => item.preset === preset);
    setEditingAgentId(null);
    setFormPreset(preset);
    setFormName(tpl?.name || t('agent.acpPreset.custom.name'));
    setFormCommand(tpl?.command || '');
    setFormArgs((tpl?.args || []).join(' '));
    setFormCwd('');
    setFormDescription(tpl?.description || '');
    setFormAutoApprove(tpl?.defaultAutoApproveSafeReads ?? true);
    setShowProfileEditor(true);
  }, [t]);

  useEffect(() => {
    if (!presetRequest || appliedPresetSeqRef.current === presetRequest.seq) return;
    appliedPresetSeqRef.current = presetRequest.seq;
    applyPresetTemplate(presetRequest.preset);
  }, [applyPresetTemplate, presetRequest]);

  const openEditProfile = useCallback((agent: AcpAgentProfile) => {
    setEditingAgentId(agent.id);
    setFormPreset((agent.preset as AcpAgentPreset) || 'custom');
    setFormName(agent.name);
    setFormCommand(agent.command);
    setFormArgs(agent.args.join(' '));
    setFormCwd(agent.cwd || '');
    setFormDescription(agent.description || '');
    setFormAutoApprove(agent.autoApproveSafeReads);
    setShowProfileEditor(true);
  }, []);

  const handleSaveProfile = useCallback(async () => {
    const name = formName.trim();
    const command = formCommand.trim();
    if (!name || !command) {
      onActionNotice(t('agent.acpSurface.notice.fillNameAndCommand'));
      return;
    }
    setSavingProfile(true);
    onActionNotice(null);
    try {
      const args = formArgs
        .trim()
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const saved = await upsertAgent({
        id: editingAgentId,
        name,
        preset: formPreset,
        command,
        args,
        cwd: formCwd.trim() || null,
        description: formDescription.trim() || null,
        enabled: true,
        autoApproveSafeReads: formAutoApprove,
      });
      onSelectAgent(saved.id);
      setShowProfileEditor(false);
      setEditingAgentId(null);
      toast.success(t('agent.acpSurface.toast.savedClient', { name: saved.name }));
    } catch (err) {
      onActionNotice(
        t('agent.acpSurface.notice.saveFailed', { error: err instanceof Error ? err.message : String(err) }),
      );
    } finally {
      setSavingProfile(false);
    }
  }, [
    editingAgentId,
    formArgs,
    formAutoApprove,
    formCommand,
    formCwd,
    formDescription,
    formName,
    formPreset,
    onActionNotice,
    onSelectAgent,
    t,
    upsertAgent,
  ]);

  const handleAdoptCandidate = useCallback(
    async (candidate: AcpDiscoveredCandidate) => {
      onActionNotice(null);
      try {
        const saved = await upsertAgent({
          name: candidate.name,
          preset: candidate.preset,
          command: candidate.resolvedPath || candidate.command,
          args: candidate.args,
          enabled: true,
          autoApproveSafeReads: true,
          description: candidate.version
            ? t('agent.acp.notes.detectedWithVersion', { version: candidate.version })
            : t('agent.acp.notes.detected'),
        });
        onSelectAgent(saved.id);
        toast.success(t('agent.acpSurface.toast.adoptedClient', { name: saved.name }));
      } catch (err) {
        onActionNotice(
          t('agent.acpSurface.notice.adoptFailed', { error: err instanceof Error ? err.message : String(err) }),
        );
      }
    },
    [onActionNotice, onSelectAgent, t, upsertAgent],
  );

  return (
    <>
      <div className="rcx-acp-panel-backdrop" onClick={onClose} aria-hidden="true" />
      <aside
        ref={panelRef}
        id="acp-executor-management"
        role="dialog"
        aria-modal="true"
        aria-labelledby="acp-executor-management-title"
        className="rcx-acp-panel rcx-acp-manager min-h-0 flex-col border-l border-line bg-surface-2 shadow-card"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-line px-4 py-3">
          <div>
            <h2 id="acp-executor-management-title" className="text-sm font-semibold text-ink">{t('agent.acpSurface.executors.title')}</h2>
            <p className="mt-1 text-xs text-ink-3">{t('agent.acpSurface.executors.subtitle', { adopted: agents.length, discovered: discovered.length })}</p>
          </div>
          <button type="button" data-panel-close aria-label={t('agent.acpSurface.executors.closeAria')} onClick={onClose} className="rounded-lg p-1.5 text-ink-3 hover:bg-fill-hover hover:text-ink"><X size={16} /></button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={discovering || discoveringLocalSessions}
              onClick={() => { void discoverLocalAgents(); void discoverLocalSessions(); }}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-4 px-2.5 text-xs text-ink-2 hover:bg-fill-hover disabled:opacity-50"
            >
              {discovering || discoveringLocalSessions ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
              <span>{t('agent.acpSurface.executors.rescanBtn')}</span>
            </button>
            {unadoptedCount > 0 ? (
              <button type="button" disabled={adoptingAll} onClick={() => void onAdoptAll()} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-white hover:bg-primary-hover disabled:opacity-50">
                {adoptingAll ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                <span>{t('agent.acpSurface.executors.adoptAllCountBtn', { count: unadoptedCount })}</span>
              </button>
            ) : null}
            <button type="button" onClick={() => applyPresetTemplate('custom')} className="inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-surface-4 px-2.5 text-xs text-ink-2 hover:bg-fill-hover">
              <Plus size={13} /><span>{t('agent.acpSurface.executors.addCustomBtn')}</span>
            </button>
          </div>
          {/* 快捷新增 / 编辑抽屉卡 */}
          {showProfileEditor ? (
            <section className="rounded-2xl border border-primary/35 bg-surface-4 p-3.5 shadow-card">
              <div className="mb-2.5 flex items-center justify-between">
                <h2 className="text-xs font-semibold text-ink">
                  {editingAgentId ? t('agent.acpSurface.executors.editFormTitle') : t('agent.acpSurface.executors.addFormTitle')}
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setShowProfileEditor(false);
                    setEditingAgentId(null);
                  }}
                  className="text-xs text-ink-3 hover:text-ink"
                >
                  {t('common.cancel')}
                </button>
              </div>
              <div className="mb-2.5 flex flex-wrap gap-1">
                {ACP_PRESET_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.preset}
                    type="button"
                    onClick={() => {
                      setFormPreset(tpl.preset);
                      if (!editingAgentId) {
                        setFormName(tpl.name);
                        setFormCommand(tpl.command);
                        setFormArgs(tpl.args.join(' '));
                        setFormDescription(tpl.description);
                        setFormAutoApprove(tpl.defaultAutoApproveSafeReads);
                      }
                    }}
                    className={`rounded-full border px-2 py-0.5 text-2xs transition ${
                      formPreset === tpl.preset
                        ? 'border-primary/40 bg-primary/15 font-medium text-primary'
                        : 'border-line bg-surface-2 text-ink-3 hover:text-ink'
                    }`}
                  >
                    {tpl.name}
                  </button>
                ))}
              </div>
              <div className="space-y-2 text-xs">
                <input
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder={t('agent.acpSurface.executors.namePlaceholder')}
                  className="h-8 w-full rounded-lg border border-line bg-surface-2 px-2.5 text-xs text-ink outline-none focus:border-primary"
                />
                <input
                  value={formCommand}
                  onChange={(e) => setFormCommand(e.target.value)}
                  placeholder={t('agent.acpSurface.executors.commandPlaceholder')}
                  className="h-8 w-full rounded-lg border border-line bg-surface-2 px-2.5 font-mono text-xs text-ink outline-none focus:border-primary"
                />
                <input
                  value={formArgs}
                  onChange={(e) => setFormArgs(e.target.value)}
                  placeholder={t('agent.acpSurface.executors.argsPlaceholder')}
                  className="h-8 w-full rounded-lg border border-line bg-surface-2 px-2.5 font-mono text-xs text-ink outline-none focus:border-primary"
                />
                <input
                  value={formCwd}
                  onChange={(e) => setFormCwd(e.target.value)}
                  placeholder={t('agent.acpSurface.executors.cwdPlaceholder')}
                  className="h-8 w-full rounded-lg border border-line bg-surface-2 px-2.5 text-xs text-ink outline-none focus:border-primary"
                />
                <input
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  placeholder={t('agent.acpSurface.executors.descPlaceholder')}
                  className="h-8 w-full rounded-lg border border-line bg-surface-2 px-2.5 text-xs text-ink outline-none focus:border-primary"
                />
                <label className="flex items-center gap-2 text-xs text-ink-2">
                  <input
                    type="checkbox"
                    checked={formAutoApprove}
                    onChange={(e) => setFormAutoApprove(e.target.checked)}
                    className="rounded border-line"
                  />
                  {t('agent.acpSurface.executors.autoApproveReads')}
                </label>
                <button
                  type="button"
                  disabled={savingProfile}
                  onClick={() => void handleSaveProfile()}
                  className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-primary text-xs font-medium text-white shadow-raise transition hover:bg-primary-hover disabled:opacity-50"
                >
                  {savingProfile ? <Loader2 size={13} className="animate-spin" /> : null}
                  {t('agent.acpSurface.executors.saveProfileBtn')}
                </button>
              </div>
            </section>
          ) : null}

          {/* Section 1: 发现本机 Agent */}
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-ink-2">
                {t('agent.acpSurface.discovered.heading', { count: discovered.length })}
              </span>
              {unadoptedCount > 0 ? (
                <button
                  type="button"
                  disabled={adoptingAll}
                  onClick={() => void onAdoptAll()}
                  className="text-xs font-medium text-primary hover:underline disabled:opacity-50"
                >
                  {t('agent.acpSurface.discovered.adoptAllBtn')}
                </button>
              ) : null}
            </div>

            {discovering && discovered.length === 0 ? (
              <div className="flex items-center gap-2 rounded-xl border border-line bg-surface-4 p-3 text-xs text-ink-3 shadow-raise">
                <Loader2 size={13} className="animate-spin text-primary" />
                <span>{t('agent.acpSurface.discovered.scanning')}</span>
              </div>
            ) : discovered.length === 0 ? (
              <div className="rounded-xl border border-dashed border-line bg-surface-3/60 p-3 text-xs text-ink-3">
                {t('agent.acpSurface.discovered.empty')}
              </div>
            ) : (
              <div className="space-y-1.5">
                {discovered.map((cand) => {
                  const transportKind = resolveTransportKind(cand.preset, cand.args);
                  const transport = t(transportKind === 'bridge' ? 'agent.acpPreset.transport.bridge' : 'agent.acpPreset.transport.native');
                  return (
                    <div
                      key={`${cand.preset}-${cand.command}`}
                      className="flex items-center justify-between gap-2 rounded-xl border border-line bg-surface-4 p-2.5 shadow-raise"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-xs font-semibold text-ink">
                            {cand.name}
                          </span>
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-2xs font-medium ${
                              transportKind === 'native'
                                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                : 'bg-primary/10 text-primary'
                            }`}
                          >
                            {transport}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate font-mono text-xs text-ink-3">
                          {cand.version || cand.resolvedPath || cand.command}
                        </div>
                      </div>
                      {cand.alreadyRegistered ? (
                        <span className="shrink-0 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-2xs font-medium text-emerald-700 dark:text-emerald-300">
                          {t('agent.acpSurface.discovered.adoptedBadge')}
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleAdoptCandidate(cand)}
                          className="shrink-0 rounded-lg bg-primary px-2.5 py-1 text-xs font-medium text-white shadow-raise transition hover:bg-primary-hover"
                        >
                          {t('agent.acpSurface.discovered.adoptBtn')}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Section 2: 已接入客户端 */}
          <section className="space-y-2 border-t border-line/70 pt-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-ink-2">
                {t('agent.acpSurface.adopted.heading', { count: agents.length })}
              </span>
              {loading ? <Loader2 size={12} className="animate-spin text-ink-3" /> : null}
            </div>
            {agents.length === 0 ? (
              <div className="rounded-xl border border-dashed border-line bg-surface-3/60 p-3 text-xs text-ink-3">
                {t('agent.acpSurface.adopted.empty')}
              </div>
            ) : (
              <div className="space-y-1.5">
                {agents.map((agent) => {
                  const probe = probes[agent.id];
                  const selected = launchAgentId === agent.id;
                  const transportKind = resolveTransportKind(agent.preset, agent.args);
                  const transport = t(transportKind === 'bridge' ? 'agent.acpPreset.transport.bridge' : 'agent.acpPreset.transport.native');
                  return (
                    <div
                      key={agent.id}
                      onClick={() => onSelectAgent(agent.id)}
                      className={`group cursor-pointer rounded-xl border p-2.5 transition ${
                        selected
                          ? 'border-primary/45 bg-surface-4 shadow-card ring-1 ring-primary/25'
                          : 'border-line bg-surface-4 shadow-raise hover:border-line-hover'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${
                                probe
                                  ? probe.ready
                                    ? 'bg-emerald-500'
                                    : 'bg-rose-500'
                                  : agent.enabled
                                    ? 'bg-primary'
                                    : 'bg-ink-4'
                              }`}
                            />
                            <span className="truncate text-xs font-semibold text-ink">
                              {agent.name}
                            </span>
                            <span className="rounded-full border border-line bg-surface-2 px-1.5 py-0.5 text-2xs text-ink-3">
                              {transport}
                            </span>
                          </div>
                          <div className="mt-1 truncate pl-3.5 font-mono text-xs text-ink-3">
                            {probe?.version || agent.command}
                          </div>
                        </div>
                        <div
                          className="flex shrink-0 items-center gap-0.5 opacity-75 transition-opacity group-hover:opacity-100"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            title={t('agent.acpSurface.adopted.probeTitle')}
                            onClick={() => void probeAgent(agent.id)}
                            className="rounded-md p-1 text-ink-3 hover:bg-fill-hover hover:text-ink"
                          >
                            <Activity size={12} />
                          </button>
                          <button
                            type="button"
                            title={t('common.edit')}
                            onClick={() => openEditProfile(agent)}
                            className="rounded-md p-1 text-ink-3 hover:bg-fill-hover hover:text-ink"
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            title={t('common.delete')}
                            onClick={() => void removeAgent(agent.id)}
                            className="rounded-md p-1 text-ink-3 hover:bg-rose-500/10 hover:text-rose-600"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>

                      {probe && !probe.ready ? (
                        <div className="mt-1.5 pl-3.5 text-xs text-rose-700 dark:text-rose-300">
                          {probe.reason || t('agent.acpSurface.adopted.executableMissing')}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Section 4: 本机历史会话 */}
          <section className="space-y-2 border-t border-line/70 pt-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-ink-2">
                {t('agent.acpSurface.localHistory.heading', { count: externalLocalSessions.length })}
              </span>
              {discoveringLocalSessions ? (
                <Loader2 size={12} className="animate-spin text-ink-3" />
              ) : null}
            </div>
            {externalLocalSessions.length === 0 ? (
              <div className="rounded-xl border border-dashed border-line bg-surface-3/60 p-3 text-xs text-ink-3">
                {t('agent.acpSurface.localHistory.empty')}
              </div>
            ) : (
              <div className="space-y-1.5">
                {externalLocalSessions.slice(0, 8).map((item) => {
                  const busy = resumingLocalId === item.nativeSessionId;
                  return (
                    <button
                      key={`${item.provider}:${item.sourceScope ?? 'default'}:${item.nativeSessionId}`}
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setNativeStoppedConfirmed(false);
                        setNativePreview({ item, messages: [], loading: true, error: null });
                        void acpLocalSessionMessages({
                          provider: item.provider,
                          sessionId: item.nativeSessionId,
                          sourcePath: item.sourcePath,
                          sourceScope: item.sourceScope,
                          limit: 24,
                        }).then((messages) => {
                          setNativePreview((current) => current?.item === item ? { item, messages, loading: false, error: null } : current);
                        }).catch((error: unknown) => setNativePreview((current) => current?.item === item ? {
                          ...current,
                          loading: false,
                          error: t('agent.acpSurface.localHistory.readError', { error: error instanceof Error ? error.message : String(error) }),
                        } : current));
                      }}
                      className="w-full rounded-xl border border-line bg-surface-4 p-2.5 text-left transition hover:border-primary/40 disabled:opacity-60"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="truncate text-xs font-semibold text-ink">
                          {item.title}
                        </span>
                        <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-2xs font-medium text-primary">
                          {providerDisplayLabel(item.provider)}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2 text-xs text-ink-3">
                        <span className="truncate font-mono">
                          {basenameOfPath(item.workspaceRoot, t)}
                        </span>
                        <span>{item.runtimeStatus === 'running' ? t('agent.acpSurface.localHistory.runningReadonly') : item.runtimeStatus === 'unknown' ? t('agent.acpSurface.localHistory.unknownReadonly') : formatSessionTime(item.updatedAt, locale)}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
            {nativePreview ? (
              <div className="space-y-2 rounded-xl border border-line bg-surface-4 p-3 text-xs" data-testid="native-session-preview">
                <div className="font-semibold text-ink">{nativePreview.item.title}</div>
                <div className="break-all font-mono text-ink-3">{nativePreview.item.workspaceRoot}</div>
                <div className="break-all text-ink-3">{t('agent.acpSurface.localHistory.sourceLine', { scope: nativePreview.item.sourceScope ?? t('agent.acpSurface.localHistory.defaultLocalSource') })}</div>
                <div className="max-h-56 space-y-2 overflow-y-auto">
                  {nativePreview.loading ? <p className="text-ink-3">{t('agent.acpSurface.localHistory.loadingTranscript')}</p> : nativePreview.error ? <p className="text-rose-600" role="alert">{nativePreview.error}</p> : nativePreview.messages.length ? nativePreview.messages.map((message) => <p key={message.id} className="whitespace-pre-wrap break-words text-ink-2">{message.role === 'user' ? t('agent.acpSurface.localHistory.youPrefix') : t('agent.acpSurface.localHistory.agentPrefix')}{message.text}</p>) : <p className="text-ink-3">{t('agent.acpSurface.localHistory.noReadableMessages')}</p>}
                </div>
                {nativePreview.item.provider === 'codex' ? <>
                  <p className="text-ink-3">{t('agent.acpSurface.localHistory.codexConfirmHint')}</p>
                  <label className="flex items-start gap-2 text-ink-2"><input type="checkbox" checked={nativeStoppedConfirmed} onChange={(event) => setNativeStoppedConfirmed(event.target.checked)} />{t('agent.acpSurface.localHistory.codexConfirmCheckbox')}</label>
                  <button type="button" disabled={!nativeStoppedConfirmed || Boolean(resumingLocalId)} onClick={() => void onResumeDiscoveredSession(nativePreview.item, nativeStoppedConfirmed)} className="rounded-lg bg-primary px-3 py-1.5 font-medium text-white disabled:opacity-50">{t('agent.acpSurface.localHistory.resumeOriginalBtn')}</button>
                </> : <p className="text-ink-3">{t('agent.acpSurface.localHistory.readonlyOnlyHint')}</p>}
                <button type="button" onClick={() => setNativePreview(null)} className="ml-2 text-ink-3">{t('agent.acpSurface.localHistory.closePreviewBtn')}</button>
              </div>
            ) : null}
          </section>
        </div>
      </aside>
    </>
  );
}
