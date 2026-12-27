import { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Bot,
  Cpu,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Users,
} from 'lucide-react';
import AcpWorkspaceSurface from '../components/AcpWorkspaceSurface';
import AgentRunsUsagePanel from '../components/AgentRunsUsagePanel';
import BotStudioDrawer from '../components/BotStudioDrawer';
import ButlerPluginsPage from '../components/ButlerPluginsPage';
import ButlerTokenUsagePanel from '../components/ButlerTokenUsagePanel';
import PartnerChooser from '../components/PartnerChooser';
import SpaceSidebarShell from '../components/SpaceSidebarShell';
import SquadDetailDrawer from '../components/SquadDetailDrawer';
import {
  loadSquads,
  SQUAD_HANDOFF_DAILY_LIMIT,
  SQUAD_HANDOFF_ROUND_LIMIT,
} from '../lib/squads';
import type { NativeWorkSquadRecord } from '../platform/desktopCommands';
import { useAcpAgents } from '../stores/acpAgents';
import { useAuth } from '../stores/auth';
import { useBotProfiles } from '../stores/botProfiles';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { getActivePartner } from '../stores/partners';
import { toast } from '../stores/toast';
import { useUI, type TeamSpaceTab } from '../stores/ui';
import { useWorkLedger } from '../stores/workLedger';

const TEAM_TABS: Array<{ id: TeamSpaceTab; label: string; icon: typeof Bot }> = [
  { id: 'agents', label: 'Agents', icon: Bot },
  { id: 'squads', label: '小队', icon: Users },
  { id: 'runtimes', label: '运行时', icon: Cpu },
  { id: 'skills', label: '技能', icon: Sparkles },
  { id: 'usage', label: '用量', icon: BarChart3 },
];

type AgentStatusFilter = 'all' | 'online' | 'working' | 'paused';

export default function TeamPage() {
  const scope = useAuth(() => resolveButlerAccountScope());
  const teamTab = useUI((s) => s.teamTab);
  const setTeamTab = useUI((s) => s.setTeamTab);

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
  const squads = useWorkLedger((s) => s.squads);
  const hydrateLedger = useWorkLedger((s) => s.hydrate);
  const upsertSquad = useWorkLedger((s) => s.upsertSquad);

  const activePartner = getActivePartner(scope);

  const [studioBotId, setStudioBotId] = useState<string | null>(null);
  const [studioOpen, setStudioOpen] = useState(false);
  const [partnerChooserOpen, setPartnerChooserOpen] = useState(false);
  const [showAcpWorkbench, setShowAcpWorkbench] = useState(false);
  const [agentQuery, setAgentQuery] = useState('');
  const [agentFilter, setAgentFilter] = useState<AgentStatusFilter>('all');
  const [squadDrawerOpen, setSquadDrawerOpen] = useState(false);
  const [editingSquad, setEditingSquad] = useState<NativeWorkSquadRecord | null>(null);
  const [probingId, setProbingId] = useState<string | null>(null);

  useEffect(() => {
    void hydrateBots(scope);
    void hydrateAcp();
    void hydrateLedger();
  }, [scope, hydrateBots, hydrateAcp, hydrateLedger]);

  // One-time migration: seed SQLite work_squads from legacy localStorage squads if empty
  useEffect(() => {
    if (squads.length > 0 || bots.length === 0) return;
    const legacy = loadSquads(scope);
    if (legacy.length === 0) return;
    for (const sq of legacy) {
      void upsertSquad({
        id: sq.id,
        name: sq.name,
        description: sq.description,
        mode: sq.mode,
        leaderBotId: sq.leaderBotId,
        memberBotIds: sq.memberBotIds,
        workflowStage: sq.workflowStage ?? null,
      }).catch(() => undefined);
    }
  }, [scope, squads.length, bots.length, upsertSquad]);

  const botNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const bot of bots) {
      map.set(bot.id, bot.isBuiltin && activePartner ? `${activePartner.name}（Chief）` : bot.name);
    }
    return map;
  }, [bots, activePartner]);

  // Dual-dimension workload lookup from real active runs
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

  const openCreateSquad = () => {
    setEditingSquad(null);
    setSquadDrawerOpen(true);
  };

  const openEditSquad = (sq: NativeWorkSquadRecord) => {
    setEditingSquad(sq);
    setSquadDrawerOpen(true);
  };

  const handleScanLocalClis = async () => {
    try {
      const found = await discoverLocalAgents();
      if (found.length > 0) {
        await adoptAllDiscoveredAgents();
        toast.info(`已扫描并接入 ${found.length} 个本机 CLI 运行时`);
      } else {
        toast.info('已完成本机扫描，未发现新的未接入 CLI');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '扫描本机 CLI 失败');
    }
  };

  const handleProbeAgent = async (agentId: string) => {
    setProbingId(agentId);
    try {
      const res = await probeAgent(agentId);
      if (res.ready) toast.info(`探活成功：${res.version || res.resolvedPath || '运行时就绪'}`);
      else toast.error(res.reason || '运行时不可用');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '探活失败');
    } finally {
      setProbingId(null);
    }
  };

  const onlineAcpCount = acpAgents.filter((a) => a.enabled).length;

  return (
    <div className="rx-space-shell flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
      <SpaceSidebarShell
        title="团队"
        headerRight={
          <button
            type="button"
            onClick={() => (teamTab === 'squads' ? openCreateSquad() : openBotStudio())}
            title={teamTab === 'squads' ? '新建小队' : '新建 Agent'}
            className="flex h-6 w-6 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink"
          >
            <Plus size={14} />
          </button>
        }
      >
        <nav className="flex flex-col gap-0.5">
          {TEAM_TABS.map(({ id, label, icon: Icon }) => {
            const active = teamTab === id;
            const meta =
              id === 'agents' ? String(bots.length || 1)
                : id === 'squads' ? String(squads.length)
                  : id === 'runtimes' ? `${onlineAcpCount + 1} 在线`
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
                {meta ? <span className="text-xs tabular-nums opacity-70">{meta}</span> : null}
              </button>
            );
          })}
        </nav>
      </SpaceSidebarShell>

      {/* Hairline Paper Canvas */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col py-2 pr-2 pl-2 md:pl-0">
        <section className="rx-paper-frame flex min-h-0 flex-1 flex-col overflow-hidden">
          <header className="flex h-11 shrink-0 items-center justify-between border-b border-line-soft px-5 text-xs">
            <div className="flex items-center gap-2">
              <span className="font-medium text-ink">
                {TEAM_TABS.find((t) => t.id === teamTab)?.label ?? '团队'}
              </span>
              {teamTab === 'agents' && (
                <span className="text-ink-3">{filteredBots.length} / {bots.length} 位成员</span>
              )}
              {teamTab === 'squads' && (
                <span className="text-ink-3">{squads.length} 个小队</span>
              )}
            </div>
            <div className="flex items-center gap-3">
              {teamTab === 'agents' && (
                <>
                  <button
                    type="button"
                    onClick={() => setPartnerChooserOpen(true)}
                    className="text-ink-3 transition-colors hover:text-ink"
                  >
                    切换 Chief 搭档
                  </button>
                  <button
                    type="button"
                    onClick={() => openBotStudio()}
                    className="text-ink-3 transition-colors hover:text-ink"
                  >
                    + 添加 Agent
                  </button>
                </>
              )}
              {teamTab === 'squads' && (
                <button
                  type="button"
                  onClick={openCreateSquad}
                  className="text-ink-3 transition-colors hover:text-ink"
                >
                  + 新建小队
                </button>
              )}
              {teamTab === 'runtimes' && (
                <>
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
                    onClick={() => setShowAcpWorkbench((v) => !v)}
                    className="text-ink-3 transition-colors hover:text-ink"
                  >
                    {showAcpWorkbench ? '返回列表' : '打开 ACP 会话工作台'}
                  </button>
                </>
              )}
            </div>
          </header>

          {/* Agents Search & Status Filter Subbar */}
          {teamTab === 'agents' && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft bg-surface-3/40 px-5 py-2 text-xs">
              <div className="relative flex items-center">
                <Search size={12} className="pointer-events-none absolute left-2 text-ink-4" />
                <input
                  type="text"
                  value={agentQuery}
                  onChange={(e) => setAgentQuery(e.target.value)}
                  placeholder="搜索 Agent 名称、职责、模型…"
                  className="h-7 w-56 rounded-md border border-line-soft bg-surface-4 pr-2 pl-6 text-xs text-ink outline-none placeholder:text-ink-4 focus:border-primary/60"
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
                    className={`rounded-md px-2 py-0.5 text-xs transition-colors ${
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

          <div className="min-h-0 flex-1 overflow-y-auto">
            {teamTab === 'agents' && (
              <div className="divide-y divide-line-soft">
                {filteredBots.map((bot) => {
                  const displayName = bot.isBuiltin && activePartner ? activePartner.name : bot.name;
                  const initials = Array.from(displayName.trim())[0] ?? 'A';
                  const workload = workloadByBotId.get(bot.id);
                  return (
                    <div
                      key={bot.id}
                      onClick={() => openBotStudio(bot.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') openBotStudio(bot.id); }}
                      className="flex h-12 cursor-pointer items-center justify-between gap-4 px-5 text-xs transition-colors hover:bg-fill-hover"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-fill-2 text-2xs font-medium text-ink">
                          {initials}
                        </span>
                        <span className="w-28 shrink-0 truncate font-medium text-ink">
                          {displayName}
                          {bot.isBuiltin ? <span className="ml-1.5 font-normal text-ink-3">Chief</span> : null}
                        </span>
                        <span className="truncate text-ink-3">{bot.purpose || `@${bot.slug}`}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-4 text-ink-3">
                        <span className="hidden md:inline">
                          {bot.engineKind === 'acp' ? `ACP · ${bot.engineAgentId || 'auto'}` : 'Pi 内置'}
                          {bot.modelOverride ? ` · ${bot.modelOverride}` : ''}
                        </span>
                        <span className="hidden sm:inline">{bot.permissionMode}</span>
                        {/* Dual-dimension Availability × Workload indicator */}
                        <span className="inline-flex items-center gap-1.5 text-xs">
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
                        <SlidersHorizontal size={13} className="opacity-60" />
                      </div>
                    </div>
                  );
                })}
                {filteredBots.length === 0 && (
                  <div className="px-5 py-10 text-center text-xs text-ink-3">
                    {bots.length === 0 ? '正在加载团队 Agent 成员…' : '没有匹配的 Agent'}
                  </div>
                )}
              </div>
            )}

            {teamTab === 'squads' && (
              <div className="divide-y divide-line-soft text-xs">
                {squads.map((sq) => (
                  <div
                    key={sq.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => openEditSquad(sq)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') openEditSquad(sq); }}
                    className="flex cursor-pointer flex-wrap items-center justify-between gap-4 px-5 py-3.5 transition-colors hover:bg-fill-hover"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-ink">{sq.name}</span>
                        <span className="rounded bg-fill-2 px-1.5 py-0.5 text-xs text-ink-3">
                          {sq.memberBotIds.length} 人
                        </span>
                      </div>
                      <div className="text-ink-3">
                        队长：{botNameById.get(sq.leaderBotId) ?? '总管家'}
                        {sq.description ? ` · ${sq.description}` : ''}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-3 text-ink-3">
                      <span className="rounded-md border border-line-soft px-2 py-0.5">
                        {sq.mode === 'direct'
                          ? `Direct 接力（≤${SQUAD_HANDOFF_ROUND_LIMIT}轮 / ${SQUAD_HANDOFF_DAILY_LIMIT}次）`
                          : 'Leader 集中调度'}
                      </span>
                      <span className="rounded-md border border-line-soft px-2 py-0.5">
                        {sq.workflowStage === 'verifying'
                          ? '列交棒：待验收'
                          : sq.workflowStage === 'in_progress'
                            ? '列交棒：进行中'
                            : '按需指派'}
                      </span>
                      <SlidersHorizontal size={13} className="opacity-60" />
                    </div>
                  </div>
                ))}
                {squads.length === 0 && (
                  <div className="flex flex-col items-center justify-center gap-3 py-16 text-ink-3">
                    <span>还没有配置协作小队</span>
                    <button
                      type="button"
                      onClick={openCreateSquad}
                      className="rounded-md bg-ink px-3 py-1.5 font-medium text-surface-1 hover:opacity-90"
                    >
                      新建第一个协作小队
                    </button>
                  </div>
                )}
              </div>
            )}

            {teamTab === 'runtimes' && (
              showAcpWorkbench ? (
                <div className="h-full min-h-0">
                  <AcpWorkspaceSurface />
                </div>
              ) : (
                <div className="divide-y divide-line-soft text-xs">
                  <div className="flex h-12 items-center justify-between px-5 transition-colors hover:bg-fill-hover">
                    <div className="flex items-center gap-2.5">
                      <span className="h-1.5 w-1.5 rounded-full bg-success" />
                      <span className="font-medium text-ink">Pi Runtime（内置常驻预热池）</span>
                      <span className="text-ink-3">本机 · 按需模型切换</span>
                    </div>
                    <span className="text-success">在线</span>
                  </div>
                  {acpAgents.map((agent) => {
                    const probe = acpProbes[agent.id];
                    const isProbing = probingId === agent.id;
                    return (
                      <div
                        key={agent.id}
                        className="flex min-h-[48px] flex-wrap items-center justify-between gap-3 px-5 py-2 transition-colors hover:bg-fill-hover"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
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
                          <span className="truncate font-mono text-xs text-ink-4">
                            {agent.command} {agent.args.join(' ')}
                          </span>
                          {probe && (
                            <span
                              className={`rounded px-1.5 py-0.5 text-xs ${
                                probe.ready ? 'bg-success/10 text-success' : 'bg-danger/10 text-danger'
                              }`}
                            >
                              {probe.ready ? (probe.version || probe.resolvedPath || '已就绪') : (probe.reason || '探活失败')}
                            </span>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-3">
                          <button
                            type="button"
                            disabled={isProbing}
                            onClick={() => void handleProbeAgent(agent.id)}
                            className="rounded border border-line-soft px-2 py-0.5 text-xs text-ink-2 hover:bg-fill-active hover:text-ink disabled:opacity-50"
                          >
                            {isProbing ? '探活中…' : '探活'}
                          </button>
                          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-ink-3">
                            <input
                              type="checkbox"
                              checked={agent.enabled}
                              onChange={() =>
                                void upsertAgent({
                                  id: agent.id,
                                  name: agent.name,
                                  preset: agent.preset,
                                  command: agent.command,
                                  args: agent.args,
                                  enabled: !agent.enabled,
                                })
                              }
                              className="accent-primary"
                            />
                            <span>{agent.enabled ? '启用' : '停用'}</span>
                          </label>
                          <button
                            type="button"
                            onClick={() => setShowAcpWorkbench(true)}
                            className="text-xs text-primary hover:underline"
                          >
                            管理/会话
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {acpAgents.length === 0 && (
                    <div className="flex flex-col items-center gap-2 px-5 py-12 text-center text-ink-3">
                      <span>尚未接入外部 ACP CLI 运行时（Claude Code / Codex / OpenCode / Gemini CLI 等）。</span>
                      <button
                        type="button"
                        disabled={discovering}
                        onClick={() => void handleScanLocalClis()}
                        className="rounded-md bg-ink px-3 py-1.5 font-medium text-surface-1 hover:opacity-90 disabled:opacity-50"
                      >
                        {discovering ? '扫描中…' : '立即扫描本机 CLI'}
                      </button>
                    </div>
                  )}
                </div>
              )
            )}

            {teamTab === 'skills' && (
              <div className="h-full min-h-0">
                <ButlerPluginsPage embedded />
              </div>
            )}

            {teamTab === 'usage' && (
              <div className="p-5">
                <AgentRunsUsagePanel />
                <ButlerTokenUsagePanel />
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

      <SquadDetailDrawer
        open={squadDrawerOpen}
        squad={editingSquad}
        bots={bots}
        onClose={() => setSquadDrawerOpen(false)}
      />

      {partnerChooserOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="选择首席 AI 搭档"
          className="rx-dialog-scrim fixed inset-0 z-50 flex items-center justify-center p-6"
          onClick={(e) => { if (e.target === e.currentTarget) setPartnerChooserOpen(false); }}
        >
          <div className="max-h-[85vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-line bg-surface-2 shadow-pop">
            <PartnerChooser scope={scope} />
          </div>
        </div>
      )}
    </div>
  );
}
