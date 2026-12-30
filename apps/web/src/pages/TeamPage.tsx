import { useEffect, useMemo, useState } from 'react';
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Cpu,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import { useBotProfiles } from '../stores/botProfiles';
import { useAcpAgents } from '../stores/acpAgents';
import { useWorkLedger } from '../stores/workLedger';
import { useProactiveChecks } from '../stores/proactiveChecks';
import { useBotLookAround } from '../stores/botLookAround';
import { useBotTrust } from '../stores/botTrust';
import { useAuth } from '../stores/auth';
import { useUI, type TeamSpaceTab } from '../stores/ui';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { getActivePartner } from '../stores/partners';
import { BUILTIN_BUTLER_BOT_ID } from '../lib/botProfiles';
import { formatVetoCountdown } from '../lib/botTrustLadder';
import { toast } from '../stores/toast';
import SpaceSidebarShell from '../components/SpaceSidebarShell';
import BotStudioDrawer from '../components/BotStudioDrawer';
import AcpWorkspaceSurface from '../components/AcpWorkspaceSurface';
import AgentRunsUsagePanel from '../components/AgentRunsUsagePanel';
import ButlerTokenUsagePanel from '../components/ButlerTokenUsagePanel';
import ButlerRoutines from '../components/ButlerRoutines';
import BotLookAroundSettingsCard from '../components/BotLookAroundSettingsCard';
import HarnessSurface from '../components/HarnessSurface';
import ButlerPluginsPage from '../components/ButlerPluginsPage';
import PartnerChooser from '../components/PartnerChooser';

type AgentStatusFilter = 'all' | 'online' | 'working' | 'paused';

const AGENT_SPACE_TABS: { id: TeamSpaceTab; label: string; icon: typeof Bot }[] = [
  { id: 'agents', label: '员工与引擎', icon: Bot },
  { id: 'autopilots', label: '自动巡逻', icon: Zap },
  { id: 'guardrails', label: '权限红线', icon: ShieldCheck },
  { id: 'skills', label: '技能与插件', icon: Puzzle },
];

const RADAR_INTERVAL_CHOICES = [5, 10, 15, 30, 60] as const;

const EVERY_LABELS: Record<string, string> = {
  '30m': '每 30 分钟',
  '2h': '每 2 小时',
  morning: '每天早间（08:00）',
  mornings: '每天早间（08:00）',
  daily: '每天（09:00）',
};

const DEFAULT_ENGLISH_CHIEF_PURPOSE = 'Coordinates daily operations, work ledger triage, and multi-worker delegation.';

function ToggleSwitch({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
        checked ? 'bg-(--action-bg)' : 'bg-fill-3'
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform ${
          checked ? 'translate-x-4.5' : 'translate-x-0.5'
        }`}
      />
    </button>
  );
}

/**
 * 统一「员工」空间：
 * 将原「团队」与「自动化」合并为一个以 AI 员工为中心的空间：
 * 员工与引擎 / 自动巡逻 / 权限红线 / 技能与插件。
 */
export default function TeamPage() {
  const scope = useAuth(() => resolveButlerAccountScope());
  const teamTab = useUI((s) => s.teamTab);
  const setTeamTab = useUI((s) => s.setTeamTab);
  const setModule = useUI((s) => s.setModule);

  const bots = useBotProfiles((s) => s.bots);
  const hydrateBots = useBotProfiles((s) => s.hydrateBots);
  const acpAgents = useAcpAgents((s) => s.agents);
  const acpProbes = useAcpAgents((s) => s.probes);
  const discovering = useAcpAgents((s) => s.discovering);
  const hydrateAcp = useAcpAgents((s) => s.hydrate);
  const discoverLocalAgents = useAcpAgents((s) => s.discoverLocalAgents);
  const adoptAllDiscoveredAgents = useAcpAgents((s) => s.adoptAllDiscoveredAgents);
  const probeAgent = useAcpAgents((s) => s.probeAgent);
  const upsertAgent = useAcpAgents((s) => s.upsertAgent);

  const runs = useWorkLedger((s) => s.runs);
  const hydrateLedger = useWorkLedger((s) => s.hydrate);

  const proactiveSettings = useProactiveChecks((s) => s.settings);
  const hydrateProactive = useProactiveChecks((s) => s.hydrate);
  const updateProactive = useProactiveChecks((s) => s.update);

  const lookScope = useBotLookAround((s) => s.accountScope);
  const botStatesById = useBotLookAround((s) => s.botStatesById);
  const runningByBotId = useBotLookAround((s) => s.runningByBotId);
  const hydrateLookAround = useBotLookAround((s) => s.hydrate);
  const updateLookAround = useBotLookAround((s) => s.updateSetting);

  const vetoActions = useBotTrust((s) => s.vetoActions);
  const refreshVetoActions = useBotTrust((s) => s.refreshVetoActions);
  const cancelVeto = useBotTrust((s) => s.cancelVeto);
  const approveVetoNow = useBotTrust((s) => s.approveVetoNow);

  const activePartner = getActivePartner(scope);
  const chiefName = activePartner?.name || '总管家';

  const [studioBotId, setStudioBotId] = useState<string | null>(null);
  const [studioOpen, setStudioOpen] = useState(false);
  const [partnerChooserOpen, setPartnerChooserOpen] = useState(false);
  const [usageModalOpen, setUsageModalOpen] = useState(false);
  const [showAcpWorkbench, setShowAcpWorkbench] = useState(false);
  const [agentQuery, setAgentQuery] = useState('');
  const [agentFilter, setAgentFilter] = useState<AgentStatusFilter>('all');
  const [probingId, setProbingId] = useState<string | null>(null);
  const [lookAroundDrawerOpen, setLookAroundDrawerOpen] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    void hydrateBots(scope);
    void hydrateAcp();
    void hydrateLedger();
    hydrateProactive(scope);
    hydrateLookAround(scope);
    void refreshVetoActions(scope).catch(() => undefined);
  }, [scope, hydrateBots, hydrateAcp, hydrateLedger, hydrateProactive, hydrateLookAround, refreshVetoActions]);

  const pendingVetos = useMemo(
    () => vetoActions.filter((v) => v.status === 'pending' || v.status === 'ready_to_execute'),
    [vetoActions],
  );

  useEffect(() => {
    if (pendingVetos.length === 0) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [pendingVetos.length]);

  const workloadByBotId = useMemo(() => {
    const map = new Map<string, 'working' | 'queued'>();
    for (const run of runs) {
      if (run.status === 'running' || run.status === 'verifying') {
        map.set(run.agentId, 'working');
      } else if (run.status === 'queued' && map.get(run.agentId) !== 'working') {
        map.set(run.agentId, 'queued');
      }
    }
    return map;
  }, [runs]);

  const filteredBots = useMemo(() => {
    const q = agentQuery.trim().toLowerCase();
    return bots.filter((bot) => {
      const workload = workloadByBotId.get(bot.id);
      if (agentFilter === 'paused' && !bot.paused) return false;
      if (agentFilter === 'online' && bot.paused) return false;
      if (agentFilter === 'working' && !workload) return false;
      if (q) {
        const display = bot.isBuiltin && activePartner ? activePartner.name : bot.name;
        const hay = `${display} ${bot.slug} ${bot.purpose} ${bot.modelOverride ?? ''} ${bot.engineAgentId ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [bots, agentQuery, agentFilter, workloadByBotId, activePartner]);

  const openBotStudio = (botId?: string) => {
    setStudioBotId(botId ?? bots[0]?.id ?? null);
    setStudioOpen(true);
  };

  const handleScanLocalClis = async () => {
    try {
      const found = await discoverLocalAgents();
      if (found.length > 0) {
        const adopted = await adoptAllDiscoveredAgents();
        toast.info(adopted.length > 0 ? `已扫描并接入 ${adopted.length} 个本机 CLI 引擎` : `检测到 ${found.length} 个本机 CLI 引擎`);
      } else {
        toast.info('未发现新的外部 CLI 引擎');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '扫描失败');
    }
  };

  const handleProbeAgent = async (agentId: string) => {
    setProbingId(agentId);
    try {
      const result = await probeAgent(agentId);
      if (result.ready) {
        toast.info(`已就绪${result.version ? ` (${result.version})` : ''}`);
      } else {
        toast.error(result.reason || '探活未通过');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '探活失败');
    } finally {
      setProbingId(null);
    }
  };

  const lookState = lookScope === scope ? botStatesById[BUILTIN_BUTLER_BOT_ID] : undefined;
  const lookRunning = Boolean(runningByBotId[BUILTIN_BUTLER_BOT_ID]);
  const lookSetting = lookState?.setting ?? { on: true, every: 'morning', weekdaysOnly: true };
  const radarEffectiveOn = proactiveSettings.radar;
  const lookEffectiveOn = proactiveSettings.enabled && lookSetting.on && !lookState?.pausedByFailures;
  const lookCadenceLabel = lookSetting.every === 'morning' || lookSetting.every === 'mornings'
    ? `${lookSetting.weekdaysOnly ? '工作日' : '每天'} 08:00`
    : `${lookSetting.weekdaysOnly ? '工作日 · ' : ''}${EVERY_LABELS[lookSetting.every] ?? lookSetting.every}`;

  const onlineAcpCount = acpAgents.filter((a) => a.enabled).length;

  return (
    <div className="rx-space-shell flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
      <SpaceSidebarShell
        title="员工"
        headerRight={
          <button
            type="button"
            onClick={() => openBotStudio()}
            title="添加员工"
            className="flex h-6 w-6 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink"
          >
            <Plus size={14} />
          </button>
        }
      >
        <nav aria-label="员工导航" className="flex flex-col gap-0.5">
          {AGENT_SPACE_TABS.map(({ id, label, icon: Icon }) => {
            const active = teamTab === id;
            const meta =
              id === 'agents'
                ? String(bots.length || 1)
                : id === 'guardrails' && pendingVetos.length > 0
                  ? String(pendingVetos.length)
                  : '';
            return (
              <button
                key={id}
                type="button"
                onClick={() => { setShowAcpWorkbench(false); setTeamTab(id); }}
                className={`flex h-7 w-full items-center justify-between rounded-md px-2 text-xs transition-colors ${
                  active ? 'bg-fill-active font-medium text-ink' : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
                }`}
              >
                <span className="flex items-center gap-2 truncate">
                  <Icon size={14} className="shrink-0 opacity-80" />
                  <span className="truncate">{label}</span>
                </span>
                {meta ? (
                  <span
                    className={`text-xs tabular-nums ${
                      id === 'guardrails' ? 'rounded-full bg-warning/15 px-1.5 py-0.5 text-2xs font-medium text-warning' : 'opacity-70'
                    }`}
                  >
                    {meta}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        <div className="mt-4 border-t border-line-soft pt-3">
          <button
            type="button"
            onClick={() => setModule('settings', 'advanced')}
            className="flex h-7 w-full items-center justify-between rounded-md px-2 text-xs text-ink-4 transition-colors hover:bg-fill-hover hover:text-ink"
          >
            <span>高级扩展（Webhook）</span>
            <ChevronRight size={12} />
          </button>
        </div>
      </SpaceSidebarShell>

      {/* Hairline Paper Canvas */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col py-2 pr-2 pl-2 md:pl-0">
        <section className="rx-paper-frame flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-y-auto">
            {teamTab === 'agents' && (
              showAcpWorkbench ? (
                <div className="flex h-full min-h-0 flex-col">
                  <div className="flex h-11 shrink-0 items-center justify-between border-b border-line-soft px-5 text-xs">
                    <span className="font-medium text-ink">本机 CLI 执行会话</span>
                    <button
                      type="button"
                      onClick={() => setShowAcpWorkbench(false)}
                      className="text-primary hover:underline"
                    >
                      返回员工与引擎
                    </button>
                  </div>
                  <div className="min-h-0 flex-1">
                    <AcpWorkspaceSurface />
                  </div>
                </div>
              ) : (
                <div className="mx-auto w-full max-w-3xl space-y-8 px-6 py-7">
                  {/* Page Header */}
                  <header className="flex flex-wrap items-start justify-between gap-4">
                    <div className="space-y-1">
                      <h1 className="text-base font-semibold text-ink">员工与引擎</h1>
                      <p className="text-xs text-ink-3">
                        {bots.length} 位员工 · {onlineAcpCount + 1} 个引擎在线
                      </p>
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => setUsageModalOpen(true)}
                        className="rounded-lg px-2.5 py-1.5 text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink"
                      >
                        用量统计
                      </button>
                      <button
                        type="button"
                        onClick={() => setPartnerChooserOpen(true)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface-3 px-2.5 py-1.5 text-ink-2 transition-colors hover:bg-fill-hover hover:text-ink"
                      >
                        <Sparkles size={13} className="opacity-75" />
                        <span>总管家形象</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openBotStudio()}
                        className="inline-flex items-center gap-1 rounded-lg bg-(--action-bg) px-3 py-1.5 font-medium text-(color:--action-fg) transition-colors hover:bg-(--action-hover)"
                      >
                        <Plus size={13} />
                        <span>添加员工</span>
                      </button>
                    </div>
                  </header>

                  {/* Search & Filter (only when user has > 4 agents) */}
                  {bots.length > 4 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="relative flex items-center">
                        <Search size={13} className="pointer-events-none absolute left-2.5 text-ink-4" />
                        <input
                          type="text"
                          value={agentQuery}
                          onChange={(e) => setAgentQuery(e.target.value)}
                          placeholder="搜索员工名称或职责…"
                          className="h-8 w-56 rounded-lg border border-line bg-surface-3 pr-2.5 pl-8 text-xs text-ink outline-none placeholder:text-ink-4 focus:border-primary/60"
                        />
                      </div>
                      <div className="flex items-center gap-1">
                        {([
                          ['all', '全部'],
                          ['online', '在线'],
                          ['working', '执行中'],
                          ['paused', '已暂停'],
                        ] as const).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => setAgentFilter(key)}
                            className={`rounded-md px-2.5 py-1 text-xs transition-colors ${
                              agentFilter === key
                                ? 'bg-fill-active font-medium text-ink'
                                : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Section 1: Agents Cards */}
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {filteredBots.map((bot) => {
                        const rawName = bot.isBuiltin && activePartner ? activePartner.name : bot.name;
                        const displayName = rawName === 'Butler' && bot.isBuiltin ? '总管家' : rawName;
                        const initials = Array.from(displayName.trim())[0] ?? 'A';
                        const workload = workloadByBotId.get(bot.id);
                        const purposeText = !bot.purpose || bot.purpose === DEFAULT_ENGLISH_CHIEF_PURPOSE
                          ? '统筹日常工作、任务分拣与协作派发'
                          : bot.purpose;
                        return (
                          <div
                            key={bot.id}
                            onClick={() => openBotStudio(bot.id)}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') openBotStudio(bot.id); }}
                            className="group flex cursor-pointer flex-col justify-between gap-3 rounded-xl border border-line bg-surface-3/60 p-4 text-left transition-colors hover:border-line-strong hover:bg-surface-3"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex min-w-0 items-center gap-2.5">
                                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-fill-2 text-xs font-semibold text-ink">
                                  {String(initials)}
                                </span>
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span className="truncate text-sm font-medium text-ink">{displayName}</span>
                                    {bot.isBuiltin && displayName !== '总管家' && (
                                      <span className="rounded bg-fill-2 px-1.5 py-0.5 text-xs text-ink-3">总管家</span>
                                    )}
                                  </div>
                                  <p className="mt-0.5 line-clamp-2 text-xs text-ink-3">{purposeText}</p>
                                </div>
                              </div>
                              <SlidersHorizontal size={13} className="mt-1 shrink-0 text-ink-4 transition-colors group-hover:text-ink-2" />
                            </div>
                            <div className="flex items-center justify-between border-t border-line-soft pt-2.5 text-xs text-ink-3">
                              <span className="truncate">
                                {bot.engineKind === 'acp' ? `CLI · ${bot.engineAgentId || 'auto'}` : 'Pi 内置'}
                                {bot.modelOverride ? ` · ${bot.modelOverride}` : ''}
                              </span>
                              <span className="inline-flex shrink-0 items-center gap-1.5">
                                <span
                                  className={`h-1.5 w-1.5 rounded-full ${
                                    bot.paused
                                      ? 'bg-ink-4'
                                      : workload === 'working'
                                        ? 'animate-pulse bg-primary'
                                        : workload === 'queued'
                                          ? 'bg-warning'
                                          : 'bg-success'
                                  }`}
                                />
                                <span>
                                  {bot.paused
                                    ? '已暂停'
                                    : workload === 'working'
                                      ? '工作中'
                                      : workload === 'queued'
                                        ? '排队中'
                                        : '空闲'}
                                </span>
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    {filteredBots.length === 0 && (
                      <div className="rounded-xl border border-line-soft py-10 text-center text-xs text-ink-3">
                        {bots.length === 0 ? '正在加载员工列表…' : '没有匹配的员工'}
                      </div>
                    )}
                  </div>

                  {/* Section 2: Local Engines */}
                  <section className="space-y-3">
                    <div className="flex items-center justify-between text-xs">
                      <h2 className="flex items-center gap-1.5 font-medium text-ink-2">
                        <Cpu size={13} className="opacity-75" />
                        <span>运行引擎</span>
                      </h2>
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          disabled={discovering}
                          onClick={() => void handleScanLocalClis()}
                          className="inline-flex items-center gap-1 text-ink-3 transition-colors hover:text-ink disabled:opacity-50"
                        >
                          <RefreshCw size={12} className={discovering ? 'animate-spin' : ''} />
                          <span>{discovering ? '扫描中…' : '扫描本机 CLI'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowAcpWorkbench(true)}
                          className="text-ink-3 transition-colors hover:text-ink"
                        >
                          会话管理
                        </button>
                      </div>
                    </div>
                    <div className="divide-y divide-line-soft rounded-xl border border-line bg-surface-3/40 text-xs">
                      <div className="flex items-center justify-between gap-4 px-4 py-3">
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="h-1.5 w-1.5 rounded-full bg-success" />
                            <span className="font-medium text-ink">Pi 内置引擎</span>
                          </div>
                          <p className="pl-3.5 text-ink-3">本机常驻 · 按需切换模型</p>
                        </div>
                        <span className="text-success">在线</span>
                      </div>
                      {acpAgents.map((agent) => {
                        const probe = acpProbes[agent.id];
                        const isProbing = probingId === agent.id;
                        return (
                          <div
                            key={agent.id}
                            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                    !agent.enabled
                                      ? 'bg-ink-4'
                                      : probe && !probe.ready
                                        ? 'bg-danger'
                                        : 'bg-success'
                                  }`}
                                />
                                <span className="truncate font-medium text-ink">{agent.name}</span>
                                {probe && (
                                  <span
                                    className={`rounded px-1.5 py-0.5 text-xs ${
                                      probe.ready ? 'bg-success/10 text-success' : 'bg-danger/10 text-danger'
                                    }`}
                                  >
                                    {probe.ready ? (probe.version || '已就绪') : (probe.reason || '探活失败')}
                                  </span>
                                )}
                              </div>
                              <p className="truncate pl-3.5 font-mono text-xs text-ink-4">
                                {agent.command} {agent.args.join(' ')}
                              </p>
                            </div>
                            <div className="flex shrink-0 items-center gap-3">
                              <button
                                type="button"
                                disabled={isProbing}
                                onClick={() => void handleProbeAgent(agent.id)}
                                className="rounded-md border border-line px-2 py-1 text-xs text-ink-2 transition-colors hover:bg-fill-hover hover:text-ink disabled:opacity-50"
                              >
                                {isProbing ? '探活中…' : '探活'}
                              </button>
                              <ToggleSwitch
                                checked={agent.enabled}
                                label={agent.enabled ? `停用 ${agent.name}` : `启用 ${agent.name}`}
                                onChange={(next) =>
                                  void upsertAgent({
                                    id: agent.id,
                                    name: agent.name,
                                    preset: agent.preset,
                                    command: agent.command,
                                    args: agent.args,
                                    enabled: next,
                                  })
                                }
                              />
                            </div>
                          </div>
                        );
                      })}
                      {acpAgents.length === 0 && (
                        <div className="flex items-center justify-between px-4 py-3 text-ink-3">
                          <span>未接入外部 CLI（Codex / Claude Code / Gemini CLI）</span>
                          <button
                            type="button"
                            disabled={discovering}
                            onClick={() => void handleScanLocalClis()}
                            className="text-primary hover:underline disabled:opacity-50"
                          >
                            扫描接入
                          </button>
                        </div>
                      )}
                    </div>
                  </section>
                </div>
              )
            )}

            {teamTab === 'autopilots' && (
              <div className="mx-auto w-full max-w-3xl space-y-8 px-6 py-7">
                {/* Page Header */}
                <header className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1">
                    <h1 className="text-base font-semibold text-ink">自动巡逻</h1>
                    <p className="text-xs text-ink-3">后台定时同步状态与查漏补缺，仅在需要你时打扰</p>
                  </div>
                  <div className="flex items-center gap-2.5 text-xs text-ink-3">
                    <span>省 Token 模式（零后台 LLM）</span>
                    <ToggleSwitch
                      checked={!proactiveSettings.enabled}
                      label="省 Token 模式（零后台 LLM）"
                      onChange={(quiet) => updateProactive(scope, { enabled: !quiet })}
                    />
                  </div>
                </header>

                {/* Section 1: Built-in Monitors */}
                <section className="space-y-3">
                  <h2 className="text-xs font-medium text-ink-2">基础盯盘</h2>
                  <div className="divide-y divide-line-soft rounded-xl border border-line bg-surface-3/40 text-xs">
                    {/* Row 1: Zero-Token Remote Radar */}
                    <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2">
                          <span
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                              radarEffectiveOn ? 'bg-success' : 'bg-ink-4/50'
                            }`}
                          />
                          <span className="font-medium text-ink">ADO / GitHub 零 Token 雷达</span>
                        </div>
                        <p className="pl-3.5 text-ink-3">
                          {proactiveSettings.radar
                            ? `默认开启 · 纯 API 轮询（每 ${proactiveSettings.radarIntervalMinutes} 分钟，0 LLM Token）`
                            : '已暂停同步 PR、CI 与新指派'}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-3">
                        <select
                          aria-label="雷达轮询频率"
                          value={proactiveSettings.radarIntervalMinutes}
                          disabled={!proactiveSettings.radar}
                          onChange={(e) => {
                            updateProactive(scope, { radarIntervalMinutes: Number(e.target.value) });
                          }}
                          className="rounded-lg border border-line bg-surface-4 px-2.5 py-1 text-xs text-ink-2 disabled:opacity-40"
                        >
                          {RADAR_INTERVAL_CHOICES.map((mins) => (
                            <option key={mins} value={mins}>
                              每 {mins} 分钟
                            </option>
                          ))}
                        </select>
                        <ToggleSwitch
                          checked={proactiveSettings.radar}
                          label={radarEffectiveOn ? '暂停雷达' : '启用雷达'}
                          onChange={(next) => updateProactive(scope, { radar: next })}
                        />
                      </div>
                    </div>

                    {/* Row 2: Daily Proactive Check */}
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2">
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                lookRunning
                                  ? 'animate-pulse bg-primary'
                                  : lookEffectiveOn
                                    ? 'bg-success'
                                    : 'bg-ink-4/50'
                              }`}
                            />
                            <span className="font-medium text-ink">每日主动巡检</span>
                          </div>
                          <p className="pl-3.5 text-ink-3">
                            {lookRunning
                              ? '正在巡检中…'
                              : !proactiveSettings.enabled
                                ? '省 Token 模式下已静音'
                                : lookState?.pausedByFailures
                                  ? '连续失败已自动暂停'
                                  : lookSetting.on
                                    ? `${chiefName} · ${lookCadenceLabel}，发现异常才提醒`
                                    : '已暂停'}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-3">
                          <button
                            type="button"
                            onClick={() => setLookAroundDrawerOpen((v) => !v)}
                            className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface-4 px-2.5 py-1 text-xs text-ink-2 transition-colors hover:bg-fill-hover hover:text-ink"
                          >
                            {lookAroundDrawerOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                            <span>{lookAroundDrawerOpen ? '收起' : '配置'}</span>
                          </button>
                          <ToggleSwitch
                            checked={lookSetting.on}
                            disabled={!proactiveSettings.enabled}
                            label={lookEffectiveOn ? '暂停主动巡检' : '启用主动巡检'}
                            onChange={(next) => updateLookAround(scope, BUILTIN_BUTLER_BOT_ID, { on: next })}
                          />
                        </div>
                      </div>
                      {lookAroundDrawerOpen && (
                        <div className="border-t border-line-soft bg-surface-4/50 px-4 py-4">
                          <BotLookAroundSettingsCard accountScope={scope} botId={BUILTIN_BUTLER_BOT_ID} />
                        </div>
                      )}
                    </div>
                  </div>
                </section>

                {/* Section 2: Scheduled Routines */}
                <section className="space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <h2 className="font-medium text-ink-2">定时任务</h2>
                    <span className="text-ink-4">按计划自动执行并汇报，异常自动暂停</span>
                  </div>
                  <ButlerRoutines embedded />
                </section>
              </div>
            )}

            {teamTab === 'guardrails' && (
              <div className="flex h-full min-h-0 flex-col">
                {pendingVetos.length > 0 && (
                  <div className="mx-auto w-full max-w-4xl shrink-0 px-6 pt-5">
                    <div className="space-y-2 rounded-xl border border-warning/30 bg-warning/5 p-4 text-xs">
                      <div className="flex items-center justify-between font-medium text-ink">
                        <span>待确认放行（{pendingVetos.length}）</span>
                        <span className="font-normal text-ink-3">倒计时结束前可随时一键否决</span>
                      </div>
                      <div className="divide-y divide-line-soft rounded-lg border border-line bg-surface-4">
                        {pendingVetos.map((veto) => (
                          <div key={veto.id} className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5">
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex items-center gap-2">
                                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" />
                                <span className="truncate font-medium text-ink">{veto.title}</span>
                                <span className="shrink-0 font-mono text-xs text-warning">
                                  {formatVetoCountdown(veto.expiresAt, nowTick).label}
                                </span>
                              </div>
                              {veto.summary && <div className="truncate pl-3.5 text-ink-3">{veto.summary}</div>}
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                              <button
                                type="button"
                                onClick={() => void cancelVeto(scope, veto.id, '用户在权限红线否决队列中否决')}
                                className="rounded-md px-2.5 py-1 text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink"
                              >
                                否决
                              </button>
                              <button
                                type="button"
                                onClick={() => void approveVetoNow(scope, veto.id)}
                                className="rounded-md bg-(--action-bg) px-3 py-1 font-medium text-(color:--action-fg) hover:bg-(--action-hover)"
                              >
                                立即放行
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
                <div className="min-h-0 flex-1">
                  <HarnessSurface accountScope={scope} embedded />
                </div>
              </div>
            )}

            {teamTab === 'skills' && (
              <div className="h-full min-h-0">
                <ButlerPluginsPage embedded />
              </div>
            )}
          </div>
        </section>
      </div>

      {studioOpen && (
        <BotStudioDrawer
          open={studioOpen}
          accountScope={scope}
          initialBotId={studioBotId ?? undefined}
          availableAcpAgents={acpAgents.map((a) => ({
            id: a.id,
            name: a.name,
            preset: a.preset,
            enabled: a.enabled,
          }))}
          onClose={() => setStudioOpen(false)}
        />
      )}

      {partnerChooserOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="选择总管家形象"
          className="rx-dialog-scrim fixed inset-0 z-50 flex items-center justify-center p-6"
          onClick={(e) => { if (e.target === e.currentTarget) setPartnerChooserOpen(false); }}
        >
          <div className="max-h-[85vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-line bg-panel shadow-pop">
            <PartnerChooser scope={scope} />
          </div>
        </div>
      )}

      {usageModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="员工用量统计"
          className="rx-dialog-scrim fixed inset-0 z-50 flex items-center justify-center p-6"
          onClick={(e) => { if (e.target === e.currentTarget) setUsageModalOpen(false); }}
        >
          <div className="flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-pop">
            <header className="flex h-12 shrink-0 items-center justify-between border-b border-line-soft px-5">
              <h2 className="text-sm font-semibold text-ink">用量与执行统计</h2>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => setUsageModalOpen(false)}
                className="flex h-7 w-7 items-center justify-center rounded-md text-ink-3 hover:bg-fill-hover hover:text-ink"
              >
                <X size={15} />
              </button>
            </header>
            <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-5">
              <AgentRunsUsagePanel />
              <ButlerTokenUsagePanel />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
