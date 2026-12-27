import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, ShieldCheck, Webhook, Zap } from 'lucide-react';
import ButlerRoutines from '../components/ButlerRoutines';
import BotLookAroundSettingsCard from '../components/BotLookAroundSettingsCard';
import HarnessSurface from '../components/HarnessSurface';
import HarnessWebhookSection from '../components/HarnessWebhookSection';
import SpaceSidebarShell from '../components/SpaceSidebarShell';
import WebhookDeliveriesPanel from '../components/WebhookDeliveriesPanel';
import {
  DEFAULT_BOT_LOOK_AROUND_SETTING,
  type LookAroundEvery,
} from '../lib/botLookAround';
import { BUILTIN_BUTLER_BOT_ID } from '../lib/botProfiles';
import { formatVetoCountdown } from '../lib/botTrustLadder';
import { useAuth } from '../stores/auth';
import { useBotLookAround } from '../stores/botLookAround';
import { useBotTrust } from '../stores/botTrust';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { getActivePartner } from '../stores/partners';
import {
  RADAR_INTERVAL_CHOICES,
  useProactiveChecks,
} from '../stores/proactiveChecks';
import { useUI, type AutopilotsSpaceTab } from '../stores/ui';

const AUTOPILOT_TABS: Array<{ id: AutopilotsSpaceTab; label: string; icon: typeof Zap }> = [
  { id: 'autopilots', label: 'Autopilots', icon: Zap },
  { id: 'guardrails', label: '护栏与否决', icon: ShieldCheck },
  { id: 'webhooks', label: 'Webhook', icon: Webhook },
];

const EVERY_LABELS: Record<LookAroundEvery, string> = {
  'every-2h': '每 2 小时',
  'every-4h': '每 4 小时',
  'twice-daily': '每天 2 次（08:00 / 13:00）',
  mornings: '每天早间（08:00）',
};

export default function AutopilotsPage() {
  const scope = useAuth(() => resolveButlerAccountScope());
  const tab = useUI((s) => s.autopilotsTab);
  const setTab = useUI((s) => s.setAutopilotsTab);

  const proactiveSettings = useProactiveChecks((s) => s.settings);
  const hydrateProactive = useProactiveChecks((s) => s.hydrate);
  const updateProactive = useProactiveChecks((s) => s.update);

  const lookScope = useBotLookAround((s) => s.accountScope);
  const botStatesById = useBotLookAround((s) => s.botStatesById);
  const runningByBotId = useBotLookAround((s) => s.runningByBotId);
  const hydrateLookAround = useBotLookAround((s) => s.hydrate);
  const updateLookAround = useBotLookAround((s) => s.updateSetting);

  const [lookAroundDrawerOpen, setLookAroundDrawerOpen] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const vetoActions = useBotTrust((s) => s.vetoActions);
  const refreshVetoActions = useBotTrust((s) => s.refreshVetoActions);
  const cancelVeto = useBotTrust((s) => s.cancelVeto);
  const approveVetoNow = useBotTrust((s) => s.approveVetoNow);

  const pendingVetos = useMemo(
    () => vetoActions.filter((v) => v.status === 'pending' || v.status === 'ready_to_execute'),
    [vetoActions],
  );

  const partner = getActivePartner(scope);
  const chiefName = partner?.name || '总管家';

  useEffect(() => {
    hydrateProactive(scope);
    hydrateLookAround(scope);
    void refreshVetoActions(scope).catch(() => undefined);
  }, [scope, hydrateProactive, hydrateLookAround, refreshVetoActions]);

  useEffect(() => {
    if (pendingVetos.length === 0) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [pendingVetos.length]);

  const lookState = lookScope === scope ? botStatesById[BUILTIN_BUTLER_BOT_ID] : undefined;
  const lookSetting = lookState?.setting ?? DEFAULT_BOT_LOOK_AROUND_SETTING;
  const lookRunning = lookScope === scope && Boolean(runningByBotId[BUILTIN_BUTLER_BOT_ID]);
  const lookEffectiveOn = proactiveSettings.enabled && lookSetting.on && !lookState?.pausedByFailures;
  const radarEffectiveOn = proactiveSettings.radar;

  const lookCadenceLabel = lookSetting.intervalMinutes
    ? `每 ${lookSetting.intervalMinutes} 分钟`
    : `${lookSetting.weekdaysOnly ? '工作日 · ' : ''}${EVERY_LABELS[lookSetting.every] ?? lookSetting.every}`;

  return (
    <div className="rx-space-shell flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
      <SpaceSidebarShell title="自动化">
        <nav className="flex flex-col gap-0.5">
          {AUTOPILOT_TABS.map(({ id, label, icon: Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`flex h-7 w-full items-center justify-between rounded-md px-2 text-xs transition-colors ${
                  active ? 'bg-fill-active font-medium text-ink' : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
                }`}
              >
                <span className="flex items-center gap-2 truncate">
                  <Icon size={14} className="shrink-0 opacity-80" />
                  <span className="truncate">{label}</span>
                </span>
                {id === 'guardrails' && pendingVetos.length > 0 && (
                  <span className="rounded-full bg-warning/15 px-1.5 py-0.5 font-mono text-2xs font-medium text-warning">
                    {pendingVetos.length}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </SpaceSidebarShell>

      {/* Hairline Paper Canvas */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col py-2 pr-2 pl-2 md:pl-0">
        <section className="rx-paper-frame flex min-h-0 flex-1 flex-col overflow-hidden">
          <header className="flex h-11 shrink-0 items-center justify-between border-b border-line-soft px-5 text-xs">
            <span className="font-medium text-ink">
              {AUTOPILOT_TABS.find((t) => t.id === tab)?.label ?? '自动化'}
            </span>
            <label className="flex cursor-pointer items-center gap-2 text-ink-3">
              <input
                type="checkbox"
                checked={!proactiveSettings.enabled}
                onChange={(e) => { updateProactive(scope, { enabled: !e.target.checked }); }}
                className="accent-primary"
              />
              <span>省 Token 模式（零后台 LLM）</span>
            </label>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {tab === 'autopilots' && (
              <div className="divide-y divide-line-soft">
                {/* Flat Row 1: Proactive Look-Around */}
                <div>
                  <div className="flex min-h-[48px] items-center justify-between gap-4 px-5 py-2.5 text-xs transition-colors hover:bg-fill-hover">
                    <button
                      type="button"
                      onClick={() => setLookAroundDrawerOpen((v) => !v)}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left"
                    >
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          lookRunning
                            ? 'animate-pulse bg-primary'
                            : lookEffectiveOn
                              ? 'bg-success'
                              : 'bg-ink-4/50'
                        }`}
                      />
                      <span className="shrink-0 font-medium text-ink">主动环顾（Look-Around）</span>
                      <span className="truncate text-ink-3">
                        {lookRunning
                          ? '正在巡检...'
                          : !proactiveSettings.enabled
                            ? '省 Token 模式已静音'
                            : lookState?.pausedByFailures
                              ? '连续失败已自动暂停'
                              : lookSetting.on
                                ? `${chiefName} · ${lookCadenceLabel}`
                                : '已关闭'}
                      </span>
                    </button>
                    <div className="flex shrink-0 items-center gap-3">
                      <label className="flex cursor-pointer items-center gap-1.5 text-ink-3">
                        <input
                          type="checkbox"
                          checked={lookSetting.on}
                          disabled={!proactiveSettings.enabled}
                          onChange={(e) => {
                            updateLookAround(scope, BUILTIN_BUTLER_BOT_ID, { on: e.target.checked });
                          }}
                          className="accent-primary"
                        />
                        <span>{lookEffectiveOn ? '启用' : '暂停'}</span>
                      </label>
                      <button
                        type="button"
                        onClick={() => setLookAroundDrawerOpen((v) => !v)}
                        className="flex items-center gap-1 rounded-md border border-line-soft px-2 py-1 text-xs text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink"
                      >
                        {lookAroundDrawerOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                        <span>{lookAroundDrawerOpen ? '收起' : '配置'}</span>
                      </button>
                    </div>
                  </div>
                  {lookAroundDrawerOpen && (
                    <div className="border-t border-line-soft bg-surface-3/40 px-5 py-4">
                      <BotLookAroundSettingsCard accountScope={scope} botId={BUILTIN_BUTLER_BOT_ID} />
                    </div>
                  )}
                </div>

                {/* Flat Row 2: Zero-Token Remote Radar */}
                <div className="flex min-h-[48px] items-center justify-between gap-4 px-5 py-2.5 text-xs transition-colors hover:bg-fill-hover">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        radarEffectiveOn ? 'bg-success' : 'bg-ink-4/50'
                      }`}
                    />
                    <span className="shrink-0 font-medium text-ink">ADO / GitHub 零 Token 雷达</span>
                    <span className="truncate text-ink-3">
                      {proactiveSettings.radar
                        ? `默认开启 · 纯 API 轮询（每 ${proactiveSettings.radarIntervalMinutes} 分钟，0 LLM Token）`
                        : '已关闭'}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <select
                      aria-label="雷达轮询频率"
                      value={proactiveSettings.radarIntervalMinutes}
                      disabled={!proactiveSettings.radar}
                      onChange={(e) => {
                        updateProactive(scope, { radarIntervalMinutes: Number(e.target.value) });
                      }}
                      className="rounded-md border border-line-soft bg-surface-4 px-2 py-1 text-xs text-ink-2 disabled:opacity-50"
                    >
                      {RADAR_INTERVAL_CHOICES.map((mins) => (
                        <option key={mins} value={mins}>
                          每 {mins} 分钟
                        </option>
                      ))}
                    </select>
                    <label className="flex cursor-pointer items-center gap-1.5 text-ink-3">
                      <input
                        type="checkbox"
                        checked={proactiveSettings.radar}
                        onChange={(e) => {
                          updateProactive(scope, { radar: e.target.checked });
                        }}
                        className="accent-primary"
                      />
                      <span>{radarEffectiveOn ? '启用' : '暂停'}</span>
                    </label>
                  </div>
                </div>

                {/* Compact Routines Section */}
                <div className="min-h-0">
                  <div className="flex h-9 items-center justify-between bg-surface-3/30 px-5 text-xs font-medium text-ink-3">
                    <span>定时例行任务（Routines）</span>
                    <span>支持只读巡检、静默跳过与连续失败自动熔断</span>
                  </div>
                  <ButlerRoutines />
                </div>
              </div>
            )}

            {tab === 'guardrails' && (
              <div className="flex h-full min-h-0 flex-col">
                <div className="shrink-0 border-b border-line-soft bg-surface-3/40 px-5 py-3 text-xs">
                  {pendingVetos.length === 0 ? (
                    <div className="flex items-center justify-between text-ink-3">
                      <span>待否决队列空闲 · 需人工确认的外写/推送动作会在此倒计时等待</span>
                      <span className="font-mono text-xs text-success">0 待处理</span>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between font-medium text-ink">
                        <span>待否决倒计时队列（{pendingVetos.length}）</span>
                        <span className="text-xs font-normal text-ink-3">倒计时结束前可随时一键否决</span>
                      </div>
                      <div className="divide-y divide-line-soft rounded-lg border border-line-soft bg-surface-4">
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
                                onClick={() => void cancelVeto(scope, veto.id, '用户在护栏否决队列中否决')}
                                className="rounded-md px-2.5 py-1 text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink"
                              >
                                否决
                              </button>
                              <button
                                type="button"
                                onClick={() => void approveVetoNow(scope, veto.id)}
                                className="rounded-md bg-primary px-3 py-1 font-medium text-white hover:opacity-90"
                              >
                                立即放行
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
                <div className="min-h-0 flex-1">
                  <HarnessSurface accountScope={scope} embedded />
                </div>
              </div>
            )}

            {tab === 'webhooks' && (
              <div className="p-5">
                <HarnessWebhookSection
                  accountScope={scope}
                  botId={BUILTIN_BUTLER_BOT_ID}
                  botName={chiefName}
                />
                <WebhookDeliveriesPanel accountScope={scope} />
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
