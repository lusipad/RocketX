import { Activity, ListChecks, Sparkles } from 'lucide-react';
import { useI18n } from '../i18n';

export interface ChiefQuickAction {
  id: 'progress' | 'gaps' | 'delegate';
  label: string;
  enLabel: string;
  title: string;
  enTitle: string;
  prompt: string;
  enPrompt: string;
}

export const CHIEF_QUICK_ACTIONS: readonly ChiefQuickAction[] = [
  {
    id: 'progress',
    label: '进度体检',
    enLabel: 'Progress Check',
    title: '拉取工作卡、运行状态与 PR/CI，生成交互式进度面板',
    enTitle: 'Inspect work cards, live runs, and PR/CI status in an interactive panel',
    prompt:
      '请先调用 `list_work_cards` 和 `assistant_daily_brief`（必要时查 `github_list_prs`），帮我盘点最近在做的事情进度怎么样了，并用一个闭合的 ```rocketx-ui 交互式卡片呈现（包含 stat 概览、work_list 实时进度列表与卡点提示）。',
    enPrompt:
      'Call `list_work_cards` and `assistant_daily_brief` (and `github_list_prs` if needed), summarize my recent work progress, and render a closed ```rocketx-ui interactive card with stat summary, work_list, and blockers.',
  },
  {
    id: 'gaps',
    label: '查漏补缺',
    enLabel: 'Find Gaps',
    title: '核对工作卡、未读 @ 提及、待审 PR 和主动发现异常',
    enTitle: 'Cross-check work cards, unread mentions, pending PRs, and proactive discoveries',
    prompt:
      '请先调用 `list_work_cards`、`list_mentions` 和 `list_todos`，交叉核对有没有漏建工作卡、缺验收证据、超期或 CI 失败的事项，并用 ```rocketx-ui 的 checklist（batchActionKind: "create_and_dispatch"）列出来让我直接勾选处理。',
    enPrompt:
      'Call `list_work_cards`, `list_mentions`, and `list_todos` to identify untracked work, missing verification, overdue items, or failed CI, and render a ```rocketx-ui checklist (batchActionKind: "create_and_dispatch") so I can check items to act on.',
  },
  {
    id: 'delegate',
    label: '帮我分担',
    enLabel: 'Delegate',
    title: '找出可由员工先接手的事项并给出勾选派单清单',
    enTitle: 'Find work cards and discoveries that agents can pick up and dispatch in one click',
    prompt:
      '请调用 `list_work_cards` 和 `bot_list`，挑出目前未指派或可并行推进的工作卡与主动发现异常，按员工专长给出分担建议；用 ```rocketx-ui 的 checklist（batchActionKind: "dispatch_work_cards"）展示，方便我一键勾选开跑。',
    enPrompt:
      'Call `list_work_cards` and `bot_list` to find unassigned or parallelizable work cards and discoveries, suggest agent owners, and render a ```rocketx-ui checklist (batchActionKind: "dispatch_work_cards") for one-click dispatch.',
  },
];

const ICONS = {
  progress: Activity,
  gaps: ListChecks,
  delegate: Sparkles,
} as const;

export default function ChiefQuickActionBar({
  onTrigger,
  disabled = false,
}: {
  onTrigger: (prompt: string) => void;
  disabled?: boolean;
}) {
  const { locale } = useI18n();
  const isEn = locale === 'en-US';
  return (
    <div
      data-testid="chief-quick-action-bar"
      className="flex flex-wrap items-center gap-1.5 border-b border-line-soft bg-surface-3/40 px-3 py-1.5"
    >
      <span className="text-xs text-ink-4">{isEn ? 'Quick Actions' : '快捷指令'}</span>
      {CHIEF_QUICK_ACTIONS.map((action) => {
        const Icon = ICONS[action.id];
        return (
          <button
            key={action.id}
            type="button"
            disabled={disabled}
            title={isEn ? action.enTitle : action.title}
            onClick={() => onTrigger(isEn ? action.enPrompt : action.prompt)}
            className="inline-flex items-center gap-1 rounded-full border border-line-soft bg-surface-4 px-2.5 py-0.5 text-2xs font-medium text-ink-2 transition-colors hover:border-primary/40 hover:bg-primary/8 hover:text-primary disabled:opacity-50"
          >
            <Icon size={11} className="shrink-0" />
            <span>{isEn ? action.enLabel : action.label}</span>
          </button>
        );
      })}
    </div>
  );
}
