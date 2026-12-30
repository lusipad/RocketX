/**
 * Pure DP1 cross-space Command Palette / Omnibox search registry.
 * Unifies Work cards, Bots/Agents, Squads, Routines, and quick Space commands.
 * ZERO runtime imports from stores/, agent/, or Tauri APIs.
 */

import type {
  NativeWorkCard,
  NativeWorkSquadRecord,
} from '../platform/desktopCommands';

export type PaletteItemKind = 'command' | 'work_card' | 'agent' | 'squad' | 'routine';

export interface PaletteSearchItem {
  id: string;
  kind: PaletteItemKind;
  title: string;
  subtitle: string;
  keywords: string[];
  targetId?: string;
  commandAction?:
    | 'create_work'
    | 'open_inbox'
    | 'open_work_list'
    | 'open_work_kanban'
    | 'open_work_calendar'
    | 'open_work_ado'
    | 'open_team_agents'
    | 'open_team_squads'
    | 'open_team_runtimes'
    | 'open_autopilots'
    | 'open_guardrails'
    | 'toggle_floating_chat'
    | 'open_butler_chat'
    | 'open_settings';
}

export interface PaletteSearchSources {
  cards: readonly NativeWorkCard[];
  agents: readonly { id: string; name: string; slug?: string; paused?: boolean; engineKind?: string }[];
  squads: readonly NativeWorkSquadRecord[];
  routines: readonly { id: string; name: string; enabled: boolean; prompt?: string }[];
}

export const BUILTIN_SPACE_COMMANDS: readonly PaletteSearchItem[] = [
  {
    id: 'cmd:create-work',
    kind: 'command',
    title: '新建工作任务',
    subtitle: '快捷动作 · 打开完整建卡器 (C)',
    keywords: ['new', 'create', 'issue', 'task', 'xinjian', 'gongzuo', '新建', '任务'],
    commandAction: 'create_work',
  },
  {
    id: 'cmd:inbox',
    kind: 'command',
    title: '前往工作收件箱',
    subtitle: '工作空间 · 查看待处理通知与否决队列',
    keywords: ['inbox', 'shoujianxiang', '收件箱', '通知'],
    commandAction: 'open_inbox',
  },
  {
    id: 'cmd:kanban',
    kind: 'command',
    title: '前往工作看板',
    subtitle: '工作空间 · 4 列拖拽看板视图',
    keywords: ['kanban', 'board', '看板'],
    commandAction: 'open_work_kanban',
  },
  {
    id: 'cmd:calendar',
    kind: 'command',
    title: '前往工作日历总览',
    subtitle: '工作空间 · 日程、工作卡与 ADO 到期总览',
    keywords: ['calendar', 'rili', '日历', '日程'],
    commandAction: 'open_work_calendar',
  },
  {
    id: 'cmd:ado',
    kind: 'command',
    title: '前往工作 · Azure DevOps',
    subtitle: '工作空间 · 我的工作项、待审 PR 与构建',
    keywords: ['ado', 'devops', 'pr', 'workbench', '工作台'],
    commandAction: 'open_work_ado',
  },
  {
    id: 'cmd:floating-chat',
    kind: 'command',
    title: '展开 / 收起悬浮总管家',
    subtitle: 'AI 协作 · Ctrl+Shift+J',
    keywords: ['chief', 'butler', 'chat', 'guanjia', '总管家', '悬浮'],
    commandAction: 'toggle_floating_chat',
  },
  {
    id: 'cmd:team-agents',
    kind: 'command',
    title: '前往员工 · 员工与引擎',
    subtitle: '员工空间 · 管理 AI 员工与本机 CLI 引擎',
    keywords: ['team', 'agent', 'bot', 'runtime', 'acp', 'cli', 'codex', 'claude', '员工', '引擎'],
    commandAction: 'open_team_agents',
  },
  {
    id: 'cmd:autopilots',
    kind: 'command',
    title: '前往员工 · 自动巡逻',
    subtitle: '员工空间 · 零 Token 雷达、主动巡检与定时任务',
    keywords: ['autopilot', 'routine', 'cron', 'radar', '自动化', '巡逻', '定时'],
    commandAction: 'open_autopilots',
  },
  {
    id: 'cmd:guardrails',
    kind: 'command',
    title: '前往员工 · 权限红线',
    subtitle: '员工空间 · 自主权限边界与待否决队列',
    keywords: ['guardrail', 'veto', 'harness', '护栏', '红线', '否决'],
    commandAction: 'open_guardrails',
  },
  {
    id: 'cmd:settings',
    kind: 'command',
    title: '打开系统设置',
    subtitle: '应用设置 · AI 引擎、外观与快捷键',
    keywords: ['settings', 'preferences', 'shezhi', '设置'],
    commandAction: 'open_settings',
  },
];

function scoreMatch(query: string, fields: readonly string[]): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  let best = 0;
  for (let i = 0; i < fields.length; i += 1) {
    const val = fields[i].toLowerCase();
    if (!val) continue;
    if (val === q) best = Math.max(best, 100 - i * 5);
    else if (val.startsWith(q)) best = Math.max(best, 80 - i * 5);
    else if (val.includes(q)) best = Math.max(best, 50 - i * 5);
  }
  return best;
}

export function searchCommandPalette(
  query: string,
  sources: PaletteSearchSources,
  limit = 12,
): PaletteSearchItem[] {
  const trimmed = query.trim();
  if (!trimmed) {
    return BUILTIN_SPACE_COMMANDS.slice(0, 6);
  }

  const candidates: Array<{ item: PaletteSearchItem; score: number }> = [];

  for (const cmd of BUILTIN_SPACE_COMMANDS) {
    const s = scoreMatch(trimmed, [cmd.title, cmd.subtitle, ...cmd.keywords]);
    if (s > 0) candidates.push({ item: cmd, score: s + 10 });
  }

  for (const card of sources.cards) {
    if (card.state.waitState === 'canceled') continue;
    const s = scoreMatch(trimmed, [
      card.title,
      card.id,
      card.state.projectKey ?? '',
      card.adoProject ?? '',
      card.state.goal ?? '',
      ...(card.state.labels ?? []),
    ]);
    if (s > 0) {
      candidates.push({
        item: {
          id: `work:${card.id}`,
          kind: 'work_card',
          title: card.title,
          subtitle: `工作 · ${card.state.projectKey || card.adoProject || card.state.stage}`,
          keywords: [],
          targetId: card.id,
        },
        score: s + 5,
      });
    }
  }

  for (const agent of sources.agents) {
    const s = scoreMatch(trimmed, [agent.name, agent.slug ?? '', agent.id]);
    if (s > 0) {
      candidates.push({
        item: {
          id: `agent:${agent.id}`,
          kind: 'agent',
          title: agent.name,
          subtitle: `数字员工 · ${agent.paused ? '已暂停' : agent.engineKind === 'acp' ? 'ACP' : 'Pi 内置'}`,
          keywords: [],
          targetId: agent.id,
        },
        score: s,
      });
    }
  }

  for (const sq of sources.squads) {
    const s = scoreMatch(trimmed, [sq.name, sq.description ?? '', sq.id]);
    if (s > 0) {
      candidates.push({
        item: {
          id: `squad:${sq.id}`,
          kind: 'squad',
          title: sq.name,
          subtitle: `协作小队 · ${sq.memberBotIds.length} 名成员`,
          keywords: [],
          targetId: sq.id,
        },
        score: s,
      });
    }
  }

  for (const r of sources.routines) {
    const s = scoreMatch(trimmed, [r.name, r.prompt ?? '']);
    if (s > 0) {
      candidates.push({
        item: {
          id: `routine:${r.id}`,
          kind: 'routine',
          title: r.name,
          subtitle: `定时例程 · ${r.enabled ? '已启用' : '已暂停'}`,
          keywords: [],
          targetId: r.id,
        },
        score: s,
      });
    }
  }

  return candidates
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((c) => c.item);
}
