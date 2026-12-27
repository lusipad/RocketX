import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  PanelLeft,
  Power,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { escalateVetoClusterToHardRule } from '../agent/ketchupActions';
import { useT, type MessageKey } from '../i18n';
import { BUILTIN_BUTLER_BOT_ID } from '../lib/botProfiles';
import { useChiefIdentity } from './useChiefIdentity';
import PartnerAvatar from './PartnerAvatar';
import {
  BUILTIN_HARNESS_RULES,
  buildMemoryOnlyHarnessRules,
  clusterRecurrentVetoReasons,
  BOT_ACTION_MODES,
  deriveBotTrustTier,
  trustTierToBadgeCode,
  type ActionableVetoReasonTag,
  type BotTrustBadgeCode,
  type HarnessEnforcementLayer,
  type HarnessRuleEntry,
  type RecurrentVetoCluster,
} from '../lib/ketchupFeed';
import { useAcpAgents } from '../stores/acpAgents';
import { useAuth } from '../stores/auth';
import { useBotProfiles } from '../stores/botProfiles';
import { useBotTrust } from '../stores/botTrust';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';
import { useVetoFeedback } from '../stores/vetoFeedback';
import BotStudioDrawer from './BotStudioDrawer';
import HarnessTrailAndReflectSection from './HarnessTrailAndReflectSection';
import HarnessWebhookSection from './HarnessWebhookSection';

export interface HarnessSurfaceProps {
  accountScope?: string;
  embedded?: boolean;
}

const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const MAX_MEMORY_ONLY_RULES = 8;

const REASON_KEY_MAP: Record<ActionableVetoReasonTag, MessageKey> = {
  scope_too_wide: 'agent.ketchup.reason.scope_too_wide',
  no_red_repro: 'agent.ketchup.reason.no_red_repro',
  wrong_module: 'agent.ketchup.reason.wrong_module',
  false_positive: 'agent.ketchup.reason.false_positive',
  style_mismatch: 'agent.ketchup.reason.style_mismatch',
};

const SUGGESTED_LAYER_KEY_MAP: Record<HarnessEnforcementLayer, MessageKey> = {
  architecture: 'agent.harness.layerName.architecture',
  type_lint: 'agent.harness.layerName.type_lint',
  test: 'agent.harness.layerName.test',
};

const RULE_LAYER_KEY_MAP: Record<HarnessRuleEntry['layer'], MessageKey> = {
  architecture: 'agent.harness.pyramidLayer.architecture',
  type: 'agent.harness.pyramidLayer.type',
  lint: 'agent.harness.pyramidLayer.lint',
  test: 'agent.harness.pyramidLayer.test',
  memory: 'agent.harness.pyramidLayer.memory',
};

function tierBadgeTone(code: BotTrustBadgeCode): string {
  switch (code) {
    case 'L4':
      return 'bg-warning/15 text-warning';
    case 'L3':
    case 'L2':
      return 'bg-primary-light text-primary';
    case 'L1':
      return 'bg-fill-2 text-ink-2';
  }
}

export function HarnessSurface({ accountScope, embedded = false }: HarnessSurfaceProps) {
  const t = useT();
  const fallbackScope = useAuth(() => resolveButlerAccountScope());
  const normalizedScope = (accountScope ?? fallbackScope).trim() || DEFAULT_LOCAL_SCOPE;

  const butlerSidebarCollapsed = useUI((s) => s.butlerSidebarCollapsed);
  const toggleButlerSidebarCollapsed = useUI((s) => s.toggleButlerSidebarCollapsed);

  const profilesScope = useBotProfiles((s) => s.accountScope);
  const bots = useBotProfiles((s) => s.bots);
  const activeBotId = useBotProfiles((s) => s.activeBotId);
  const homeByBotId = useBotProfiles((s) => s.homeByBotId);
  const hydrateBots = useBotProfiles((s) => s.hydrateBots);
  const selectBot = useBotProfiles((s) => s.selectBot);
  const loadBotHome = useBotProfiles((s) => s.loadBotHome);

  const trustScope = useBotTrust((s) => s.accountScope);
  const daemonStatus = useBotTrust((s) => s.daemonStatus);
  const trustStatsByBotId = useBotTrust((s) => s.trustStatsByBotId);
  const optimisticModeByBotId = useBotTrust((s) => s.optimisticModeByBotId);
  const refreshDaemonStatus = useBotTrust((s) => s.refreshDaemonStatus);
  const refreshVetoActions = useBotTrust((s) => s.refreshVetoActions);
  const setDaemonEnabled = useBotTrust((s) => s.setDaemonEnabled);

  const feedbackScope = useVetoFeedback((s) => s.accountScope);
  const feedbackRecords = useVetoFeedback((s) => s.records);
  const escalatedByTag = useVetoFeedback((s) => s.escalatedByTag);
  const dismissedAtByTag = useVetoFeedback((s) => s.dismissedAtByTag);
  const hydrateFeedback = useVetoFeedback((s) => s.hydrate);
  const dismissCluster = useVetoFeedback((s) => s.dismissCluster);

  const acpAgents = useAcpAgents((s) => s.agents);
  const availableAcpAgents = useMemo(
    () =>
      acpAgents.map((agent) => ({
        id: agent.id,
        name: agent.name,
        preset: agent.preset,
        enabled: agent.enabled,
      })),
    [acpAgents],
  );

  const [togglingDaemon, setTogglingDaemon] = useState(false);
  const [escalatingTag, setEscalatingTag] = useState<ActionableVetoReasonTag | null>(null);
  const [homeRetryNonce, setHomeRetryNonce] = useState(0);
  const [studioOpen, setStudioOpen] = useState(false);
  const [studioBotId, setStudioBotId] = useState<string | undefined>(undefined);

  const mountedRef = useRef(true);
  const scopeRef = useRef(normalizedScope);
  const togglingDaemonRef = useRef(false);
  const escalatingRef = useRef(false);
  const loadedHomeKeysRef = useRef<Set<string>>(new Set());
  scopeRef.current = normalizedScope;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    loadedHomeKeysRef.current.clear();
    hydrateFeedback(normalizedScope);
    void hydrateBots(normalizedScope).catch(() => undefined);
    void refreshDaemonStatus(normalizedScope).catch(() => undefined);
    void refreshVetoActions(normalizedScope).catch(() => undefined);
  }, [
    normalizedScope,
    hydrateFeedback,
    hydrateBots,
    refreshDaemonStatus,
    refreshVetoActions,
  ]);

  const profilesMatchesScope = profilesScope === normalizedScope;
  const trustMatchesScope = trustScope === normalizedScope;
  const feedbackMatchesScope = feedbackScope === normalizedScope;

  const visibleBots = profilesMatchesScope ? bots : [];
  const effectiveBot = useMemo(() => {
    if (!profilesMatchesScope) return undefined;
    if (activeBotId) {
      const matched = bots.find((b) => b.id === activeBotId);
      if (matched) return matched;
    }
    return bots[0];
  }, [profilesMatchesScope, activeBotId, bots]);

  const effectiveBotId = effectiveBot?.id ?? '';
  const chief = useChiefIdentity(normalizedScope);
  const effectiveBotDisplayName = effectiveBotId === BUILTIN_BUTLER_BOT_ID ? chief.name : effectiveBot?.name ?? '';

  const activeHome = profilesMatchesScope && effectiveBotId ? homeByBotId[effectiveBotId] : undefined;

  useEffect(() => {
    if (!profilesMatchesScope || !effectiveBotId) return;
    const key = `${normalizedScope}\u0000${effectiveBotId}`;
    if (activeHome) {
      loadedHomeKeysRef.current.add(key);
      return;
    }
    if (loadedHomeKeysRef.current.has(key)) return;
    loadedHomeKeysRef.current.add(key);
    void loadBotHome(normalizedScope, effectiveBotId).catch(() => {
      loadedHomeKeysRef.current.delete(key);
    });
  }, [
    profilesMatchesScope,
    effectiveBotId,
    activeHome,
    normalizedScope,
    loadBotHome,
    homeRetryNonce,
  ]);

  const memoryOnlyRules = useMemo(
    () => buildMemoryOnlyHarnessRules(activeHome?.memoryContent ?? '', MAX_MEMORY_ONLY_RULES),
    [activeHome?.memoryContent],
  );

  const clusters = useMemo(() => {
    if (!feedbackMatchesScope) return [];
    return clusterRecurrentVetoReasons(feedbackRecords, {
      escalatedByTag,
      dismissedAtByTag,
    });
  }, [feedbackMatchesScope, feedbackRecords, escalatedByTag, dismissedAtByTag]);

  const activeClusterCount = useMemo(
    () => clusters.filter((c) => !c.escalatedRuleId).length,
    [clusters],
  );

  const daemonEnabled = trustMatchesScope ? Boolean(daemonStatus?.enabled) : false;

  const handleToggleDaemon = useCallback(async () => {
    if (togglingDaemonRef.current) return;
    const targetScope = normalizedScope;
    const nextEnabled = !daemonEnabled;
    togglingDaemonRef.current = true;
    setTogglingDaemon(true);
    try {
      await setDaemonEnabled(targetScope, nextEnabled);
      if (!mountedRef.current || scopeRef.current !== targetScope) return;
    } catch {
      if (mountedRef.current && scopeRef.current === targetScope) {
        toast.error(null, t('agent.ketchup.toastActionFailed'));
      }
    } finally {
      togglingDaemonRef.current = false;
      if (mountedRef.current) {
        setTogglingDaemon(false);
      }
    }
  }, [normalizedScope, daemonEnabled, setDaemonEnabled, t]);

  const handleEscalateCluster = useCallback(
    async (cluster: RecurrentVetoCluster) => {
      if (escalatingRef.current) return;
      const targetScope = normalizedScope;
      escalatingRef.current = true;
      setEscalatingTag(cluster.reasonTag);
      try {
        const res = await escalateVetoClusterToHardRule({
          accountScope: targetScope,
          cluster,
          botId: cluster.botIds[0] || effectiveBotId || undefined,
        });
        if (!mountedRef.current || scopeRef.current !== targetScope) return;
        if (res.ok) {
          toast.success(t('agent.harness.toastEscalated'));
        } else {
          toast.error(null, t('agent.harness.toastEscalateFailed'));
        }
      } catch {
        if (mountedRef.current && scopeRef.current === targetScope) {
          toast.error(null, t('agent.harness.toastEscalateFailed'));
        }
      } finally {
        escalatingRef.current = false;
        if (mountedRef.current) {
          setEscalatingTag(null);
        }
      }
    },
    [normalizedScope, effectiveBotId, t],
  );

  const openStudio = useCallback((botId?: string) => {
    setStudioBotId(botId);
    setStudioOpen(true);
  }, []);

  const pyramidRows: ReadonlyArray<{
    id: HarnessRuleEntry['layer'];
    width: string;
    label: string;
    badge: string;
    toneClass: string;
  }> = [
    {
      id: 'architecture',
      width: '100%',
      label: t('agent.harness.pyramidLayer.architecture'),
      badge: t('agent.harness.pyramidStrong'),
      toneClass:
        'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    },
    {
      id: 'type',
      width: '88%',
      label: t('agent.harness.pyramidLayer.type'),
      badge: t('agent.harness.pyramidStrong'),
      toneClass:
        'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    },
    {
      id: 'lint',
      width: '76%',
      label: t('agent.harness.pyramidLayer.lint'),
      badge: t('agent.harness.pyramidAuto'),
      toneClass: 'border-primary/25 bg-primary-light/70 text-primary',
    },
    {
      id: 'test',
      width: '64%',
      label: t('agent.harness.pyramidLayer.test'),
      badge: t('agent.harness.pyramidAuto'),
      toneClass: 'border-primary/20 bg-primary-light/55 text-primary',
    },
    {
      id: 'memory',
      width: '52%',
      label: t('agent.harness.pyramidLayer.memory'),
      badge: t('agent.harness.pyramidFragile', { count: memoryOnlyRules.length }),
      toneClass: 'border-warning/35 bg-warning/10 text-warning',
    },
  ];

  return (
    <section
      data-testid="harness-surface"
      aria-label={t('agent.harness.regionAria')}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-surface-2"
    >
      {!embedded && (
      <header className="flex h-[52px] min-h-[52px] shrink-0 items-center justify-between gap-3 border-b border-line bg-surface-3/80 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          {butlerSidebarCollapsed ? (
            <button
              type="button"
              onClick={toggleButlerSidebarCollapsed}
              title={t('butler.sidebar.expandTitle')}
              aria-label={t('butler.sidebar.expandAria')}
              className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink lg:flex"
            >
              <PanelLeft size={16} aria-hidden="true" />
            </button>
          ) : null}
          <ShieldCheck size={16} className="shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          <h1 className="truncate text-sm font-semibold text-ink">
            {t('agent.harness.heading')}
          </h1>
        </div>

        <button
          type="button"
          disabled={togglingDaemon}
          aria-pressed={daemonEnabled}
          onClick={() => void handleToggleDaemon()}
          className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition disabled:opacity-50 ${
            daemonEnabled
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300'
              : 'border-line bg-surface-4 text-ink-2 hover:bg-fill-hover hover:text-ink'
          }`}
        >
          {togglingDaemon ? (
            <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : (
            <Power size={13} aria-hidden="true" />
          )}
          <span>{daemonEnabled ? t('agent.harness.daemonOn') : t('agent.harness.daemonOff')}</span>
        </button>
      </header>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-7 sm:py-6">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs leading-5 text-ink-3">{t('agent.harness.subline')}</p>
            {embedded && (
              <button
                type="button"
                disabled={togglingDaemon}
                aria-pressed={daemonEnabled}
                onClick={() => void handleToggleDaemon()}
                className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition disabled:opacity-50 ${
                  daemonEnabled
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300'
                    : 'border-line bg-surface-4 text-ink-2 hover:bg-fill-hover hover:text-ink'
                }`}
              >
                {togglingDaemon ? (
                  <Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                ) : (
                  <Power size={12} aria-hidden="true" />
                )}
                <span>{daemonEnabled ? t('agent.harness.daemonOn') : t('agent.harness.daemonOff')}</span>
              </button>
            )}
          </div>

          {/* 5-Layer Inverse Trust Pyramid */}
          <div className="rounded-xl border border-line bg-surface-3 p-4 sm:p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs font-semibold text-ink">
                {t('agent.harness.pyramidTitle')}
              </h2>
              <span className="inline-flex items-center rounded-full bg-emerald-500/15 px-2 py-0.5 text-2xs font-medium text-emerald-700 dark:text-emerald-300">
                {t('agent.harness.pyramidStatusHigh')}
              </span>
            </div>

            <div className="flex flex-col items-center gap-1.5 py-1">
              {pyramidRows.map((row) => (
                <div
                  key={row.id}
                  style={{ width: row.width }}
                  className={`flex min-w-[240px] max-w-full items-center justify-between gap-3 rounded-lg border px-3.5 py-2 text-xs font-medium transition ${row.toneClass}`}
                >
                  <span className="truncate">{row.label}</span>
                  <span className="shrink-0 whitespace-nowrap rounded-full bg-surface-4/60 px-2 py-0.5 text-2xs font-semibold tabular-nums">
                    {row.badge}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Recurrent Mistake Clusters (/correct) */}
          <div
            className={`rounded-xl border bg-surface-3 p-4 sm:p-5 ${
              activeClusterCount > 0 ? 'border-rose-500/35' : 'border-line'
            }`}
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles
                  size={14}
                  className={
                    activeClusterCount > 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-ink-3'
                  }
                  aria-hidden="true"
                />
                <h2 className="text-xs font-semibold text-ink">
                  {t('agent.harness.clustersTitle')}
                </h2>
              </div>
              {activeClusterCount > 0 ? (
                <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-2xs font-semibold tabular-nums text-rose-600 dark:text-rose-400">
                  {activeClusterCount}
                </span>
              ) : null}
            </div>

            {clusters.length === 0 ? (
              <p className="rounded-lg border border-dashed border-line bg-surface-2/60 px-3.5 py-3 text-xs leading-5 text-ink-3">
                {t('agent.harness.clustersEmpty')}
              </p>
            ) : (
              <div className="flex flex-col gap-3">
                {clusters.map((cluster) => {
                  const isEscalated = Boolean(cluster.escalatedRuleId);
                  const isBusy = escalatingTag === cluster.reasonTag;
                  const reasonLabel = t(REASON_KEY_MAP[cluster.reasonTag]);
                  const layerLabel = t(SUGGESTED_LAYER_KEY_MAP[cluster.suggestedLayer]);

                  return (
                    <article
                      key={cluster.reasonTag}
                      data-testid={`harness-cluster-${cluster.reasonTag}`}
                      className={`rounded-lg border p-3.5 ${
                        isEscalated
                          ? 'border-emerald-500/25 bg-surface-2/70'
                          : 'border-rose-500/25 bg-rose-500/5'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`rounded-full px-2 py-0.5 text-2xs font-semibold tabular-nums ${
                                isEscalated
                                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {t('agent.harness.clusterCountBadge', { count: cluster.count })}
                            </span>
                            <span className="text-sm font-semibold text-ink">{reasonLabel}</span>
                          </div>
                          <p className="text-xs text-ink-2">
                            {t('agent.harness.clusterSuggestedLayer', { layer: layerLabel })}
                          </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {isEscalated ? (
                            <span className="inline-flex h-7 items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 text-2xs font-medium text-emerald-700 dark:text-emerald-300">
                              <CheckCircle2 size={12} aria-hidden="true" />
                              {t('agent.harness.btnEscalated')}
                            </span>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={Boolean(escalatingTag)}
                                onClick={() => void handleEscalateCluster(cluster)}
                                className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-primary px-2.5 text-xs font-medium text-white transition hover:bg-primary-hover disabled:opacity-50"
                              >
                                {isBusy ? (
                                  <Loader2
                                    size={12}
                                    className="animate-spin motion-reduce:animate-none"
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <ShieldCheck size={12} aria-hidden="true" />
                                )}
                                <span>{t('agent.harness.btnEscalateHardRule')}</span>
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => dismissCluster(normalizedScope, cluster.reasonTag)}
                                className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-4 px-2 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
                              >
                                <X size={12} aria-hidden="true" />
                                <span>{t('agent.harness.btnDismissCluster')}</span>
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {cluster.sampleTitles.length > 0 ? (
                        <ul className="mt-2.5 flex flex-wrap gap-1.5">
                          {cluster.sampleTitles.map((title) => (
                            <li
                              key={title}
                              className="max-w-full truncate rounded-md border border-line bg-surface-4 px-2 py-0.5 text-xs text-ink-2"
                            >
                              {title}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            )}
          </div>

          {/* Rule <-> Enforcer Table */}
          <div className="rounded-xl border border-line bg-surface-3 p-4 sm:p-5">
            <h2 className="mb-3 text-xs font-semibold text-ink">
              {t('agent.harness.tableTitle')}
            </h2>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-line text-ink-3">
                    <th className="py-2 pr-3 font-medium">{t('agent.harness.colRule')}</th>
                    <th className="py-2 pr-3 font-medium whitespace-nowrap">{t('agent.harness.colLayer')}</th>
                    <th className="py-2 pr-3 font-medium">{t('agent.harness.colEnforcer')}</th>
                    <th className="py-2 text-right font-medium whitespace-nowrap">{t('agent.harness.colStatus')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-soft">
                  {BUILTIN_HARNESS_RULES.map((rule) => (
                    <tr key={rule.id} className="align-top">
                      <td className="py-2.5 pr-3 font-medium text-ink">
                        {t(rule.titleKey as MessageKey)}
                      </td>
                      <td className="py-2.5 pr-3 whitespace-nowrap text-ink-2">
                        {t(RULE_LAYER_KEY_MAP[rule.layer])}
                      </td>
                      <td className="py-2.5 pr-3">
                        <code className="break-all font-mono text-xs text-ink-2">
                          {rule.enforcer}
                        </code>
                      </td>
                      <td className="py-2.5 text-right whitespace-nowrap">
                        <span className="inline-flex items-center rounded-full bg-emerald-500/15 px-2 py-0.5 text-2xs font-medium text-emerald-700 dark:text-emerald-300">
                          {t('agent.harness.statusEnforced')}
                        </span>
                      </td>
                    </tr>
                  ))}

                  {memoryOnlyRules.map((rule) => (
                    <tr key={rule.id} className="align-top bg-warning/[0.04]">
                      <td className="py-2.5 pr-3 text-ink">{rule.text}</td>
                      <td className="py-2.5 pr-3 whitespace-nowrap text-ink-2">
                        {t(RULE_LAYER_KEY_MAP.memory)}
                      </td>
                      <td className="py-2.5 pr-3 text-warning">
                        <span className="inline-flex items-center gap-1">
                          <AlertTriangle size={12} aria-hidden="true" />
                          {t('agent.harness.enforcerNone')}
                        </span>
                      </td>
                      <td className="py-2.5 text-right whitespace-nowrap">
                        <span className="inline-flex items-center rounded-full bg-warning/15 px-2 py-0.5 text-2xs font-medium text-warning">
                          {t('agent.harness.statusFragile')}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <HarnessTrailAndReflectSection
            accountScope={normalizedScope}
            botId={effectiveBotId}
            botName={effectiveBotDisplayName}
          />

          {!embedded && (
            <HarnessWebhookSection
              accountScope={normalizedScope}
              botId={effectiveBotId}
              botName={effectiveBotDisplayName}
            />
          )}

          {/* Team Trust Ladder (L1-L4) Grid */}
          <div className="rounded-xl border border-line bg-surface-3 p-4 sm:p-5">
            <h2 className="mb-3 text-xs font-semibold text-ink">
              {t('agent.harness.botsTitle')}
            </h2>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {visibleBots.map((bot) => {
                const isChief = bot.id === BUILTIN_BUTLER_BOT_ID;
                const displayName = isChief ? chief.name : bot.name;
                const optimisticMode = trustMatchesScope
                  ? Boolean(optimisticModeByBotId[bot.id])
                  : false;
                const tier = deriveBotTrustTier(bot.permissionMode, optimisticMode);
                const badgeCode = trustTierToBadgeCode(tier);
                const stats = trustMatchesScope ? trustStatsByBotId[bot.id] : undefined;
                const accepted = stats?.deliveries ?? 0;
                const vetoed = stats?.vetoes ?? 0;
                const isSelected = bot.id === effectiveBotId;

                return (
                  <div
                    key={bot.id}
                    className={`flex items-center justify-between gap-3 rounded-lg border p-3 transition ${
                      isSelected
                        ? 'border-primary/40 bg-surface-4'
                        : 'border-line bg-surface-2/70 hover:border-line-hover'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        selectBot(bot.id);
                        const homeKey = `${normalizedScope}\u0000${bot.id}`;
                        if (
                          bot.id === effectiveBotId &&
                          !homeByBotId[bot.id] &&
                          !loadedHomeKeysRef.current.has(homeKey)
                        ) {
                          setHomeRetryNonce((prev) => prev + 1);
                        }
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                    >
                      <span
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-surface-3 text-base"
                        aria-hidden="true"
                      >
                        {isChief ? <PartnerAvatar {...chief} size={30} /> : bot.avatarEmoji}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-xs font-semibold text-ink">
                            {displayName}
                          </span>
                          <span className={`inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-2xs font-semibold ${tierBadgeTone(badgeCode)}`}>
                            {t(BOT_ACTION_MODES[badgeCode].label)}
                          </span>
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-ink-2">{t(BOT_ACTION_MODES[badgeCode].hint)}</p>
                        <p className="mt-0.5 truncate text-xs text-ink-3 tabular-nums">
                          {t('agent.harness.botStatsLine', { accepted, vetoed })}
                        </p>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => openStudio(bot.id)}
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-line bg-surface-3 px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink"
                    >
                      <SlidersHorizontal size={12} aria-hidden="true" />
                      <span>{t('agent.harness.btnConfigureBot')}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      <BotStudioDrawer
        open={studioOpen}
        accountScope={normalizedScope}
        initialBotId={studioBotId}
        availableAcpAgents={availableAcpAgents}
        onClose={() => setStudioOpen(false)}
      />
    </section>
  );
}

export default HarnessSurface;
