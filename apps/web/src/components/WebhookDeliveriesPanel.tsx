import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, RotateCcw } from 'lucide-react';
import { isTauri } from '../lib/http';
import {
  listNativeBotWebhookDeliveries,
  replayNativeBotWebhookDelivery,
  type NativeBotWebhookDeliveryRecord,
} from '../platform/desktopCommands';
import { toast } from '../stores/toast';

export default function WebhookDeliveriesPanel({ accountScope }: { accountScope: string }) {
  const [items, setItems] = useState<NativeBotWebhookDeliveryRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [replayingId, setReplayingId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!isTauri) return;
    setLoading(true);
    try {
      const list = await listNativeBotWebhookDeliveries(accountScope);
      setItems(list);
    } catch {
      // ignore if webhook server has not recorded deliveries yet
    } finally {
      setLoading(false);
    }
  }, [accountScope]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleReplay = async (deliveryId: string) => {
    setReplayingId(deliveryId);
    try {
      await replayNativeBotWebhookDelivery(accountScope, deliveryId);
      toast.info('已重放 Webhook 载荷并重新入队');
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '重放失败');
    } finally {
      setReplayingId(null);
    }
  };

  return (
    <section className="mt-5 space-y-2.5 rounded-xl border border-line-soft bg-surface-3/40 p-4 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="font-semibold text-ink">近期 Webhook 投递日志（每端点保留最近 30 条）</h3>
          <p className="text-xs text-ink-3">查看状态码、拒收原因、匹配字段，并支持一键安全 Replay 重放。</p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void refresh()}
          className="inline-flex items-center gap-1 rounded-md border border-line-soft bg-surface-4 px-2.5 py-1 text-xs text-ink-2 hover:bg-fill-hover hover:text-ink disabled:opacity-50"
        >
          <RefreshCw size={11} className={loading ? 'animate-spin' : ''} />
          刷新
        </button>
      </div>

      {items.length === 0 ? (
        <div className="rounded-lg border border-line-soft bg-surface-4 px-3 py-6 text-center text-xs text-ink-4">
          {isTauri ? '暂无 Webhook 投递记录。外部系统 POST 触发后会在此实时展示。' : '桌面端运行时展示真实 Webhook 投递日志。'}
        </div>
      ) : (
        <div className="divide-y divide-line-soft rounded-lg border border-line-soft bg-surface-4">
          {items.slice(0, 30).map((item) => {
            const ok = item.statusCode >= 200 && item.statusCode < 300;
            return (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-xs font-medium ${
                        ok ? 'bg-success/12 text-success' : 'bg-danger/12 text-danger'
                      }`}
                    >
                      HTTP {item.statusCode}
                    </span>
                    <span className="font-mono text-xs text-ink-3">{item.webhookId.slice(0, 12)}</span>
                    {item.rejectReason && (
                      <span className="text-xs text-danger">{item.rejectReason}</span>
                    )}
                    {item.replayedFromId && (
                      <span className="rounded bg-primary/10 px-1.5 py-0.5 text-xs text-primary">
                        Replay
                      </span>
                    )}
                    <span className="font-mono text-xs text-ink-4">
                      {new Date(item.receivedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                    </span>
                  </div>
                  {item.payloadPreview && (
                    <div className="truncate font-mono text-xs text-ink-3">{item.payloadPreview}</div>
                  )}
                </div>
                <button
                  type="button"
                  disabled={replayingId === item.id}
                  onClick={() => void handleReplay(item.id)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-line-soft bg-surface-3 px-2 py-1 text-xs text-ink-2 hover:border-primary hover:text-primary disabled:opacity-50"
                >
                  <RotateCcw size={11} />
                  <span>{replayingId === item.id ? '重放中…' : 'Replay'}</span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
