import { useEffect, useState } from 'react';
import '../agent/acpButlerWiring';
import '../agent/codexHostTools';
import AppCloseSurvivalBridge from '../components/AppCloseSurvivalBridge';
import BotWakeupBridge from '../components/BotWakeupBridge';
import NeedsYouDrawer, { useGlobalAttentionBridge } from '../components/NeedsYouDrawer';
import WorkKanbanBoard from '../components/WorkKanbanBoard';
import { subscribeButlerAccountSelection } from '../platform/butlerAccountReady';
import { useAuth } from '../stores/auth';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { useUI } from '../stores/ui';

/**
 * 一级「工作」面板页面：无需经过管家二级菜单，一键直达紧凑列表/看板与主动巡检。
 */
export default function WorkPanelPage() {
  useGlobalAttentionBridge();
  const scope = useAuth(() => resolveButlerAccountScope());
  const pendingWorkTargetId = useUI((state) => state.pendingWorkTargetId);
  const consumePendingWorkTarget = useUI((state) => state.consumePendingWorkTarget);
  const [initialWork, setInitialWork] = useState<{ id: string; scope: string } | null>(null);

  useEffect(() => subscribeButlerAccountSelection(() => setInitialWork(null)), []);

  useEffect(() => {
    if (!pendingWorkTargetId) return;
    const consumed = consumePendingWorkTarget();
    if (consumed) {
      setInitialWork({ id: consumed, scope: resolveButlerAccountScope() });
    }
  }, [pendingWorkTargetId, consumePendingWorkTarget]);

  return (
    <div className="butler-workspace flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
      <main className="butler-workspace-stage flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <WorkKanbanBoard
          standalone
          defaultViewMode="list"
          initialWork={initialWork?.scope === scope ? { id: initialWork.id } : null}
        />
      </main>
      <NeedsYouDrawer />
      <AppCloseSurvivalBridge />
      <BotWakeupBridge accountScope={scope} />
    </div>
  );
}
