import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { isTauriRuntime } from '../lib/client';
import {
  buildMailboxReplyBodyJson,
  filterPendingMailboxItems,
  type MailboxMessageRecord,
} from '../lib/dispatchMailbox';
import {
  listDispatchMailboxMessages,
  replyDispatchMailboxMessage,
} from '../platform/desktopCommands';
import { toast } from '../stores/toast';
import DispatchMailboxDrawer from './DispatchMailboxDrawer';

export interface DispatchMailboxDockSectionProps {
  open?: boolean;
  onPendingCountChange?: (count: number) => void;
  className?: string;
}

export function DispatchMailboxDockSection({
  open = true,
  onPendingCountChange,
  className = '',
}: DispatchMailboxDockSectionProps) {
  const t = useT();
  const desktop = isTauriRuntime();

  const [messages, setMessages] = useState<MailboxMessageRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [replyingId, setReplyingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadMessages = useCallback(async () => {
    if (!desktop) {
      setMessages([]);
      onPendingCountChange?.(0);
      return;
    }
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const next = await listDispatchMailboxMessages({ limit: 120 });
      if (!mountedRef.current || reqSeqRef.current !== seq) return;
      setMessages(next);
      onPendingCountChange?.(filterPendingMailboxItems(next).length);
    } catch (err) {
      if (!mountedRef.current || reqSeqRef.current !== seq) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current && reqSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, [desktop, onPendingCountChange]);

  useEffect(() => {
    if (!open) return;
    void loadMessages();
  }, [loadMessages, open]);

  const handleReply = useCallback(
    async (target: MailboxMessageRecord, replyText: string): Promise<boolean> => {
      if (!desktop) return false;
      setReplyingId(target.id);
      setError(null);
      try {
        await replyDispatchMailboxMessage({
          replyToId: target.id,
          senderId: 'human:operator',
          recipientId: target.senderId,
          bodyJson: buildMailboxReplyBodyJson(replyText),
        });
        if (!mountedRef.current) return true;
        toast.success(t('agent.dispatchMailbox.repliedToast'));
        await loadMessages();
        return true;
      } catch (err) {
        if (mountedRef.current) {
          const msg = err instanceof Error ? err.message : String(err);
          setError(msg);
          toast.error(err, t('agent.dispatchMailbox.title'));
        }
        return false;
      } finally {
        if (mountedRef.current) {
          setReplyingId(null);
        }
      }
    },
    [desktop, loadMessages, t],
  );

  if (!open) return null;

  return (
    <DispatchMailboxDrawer
      docked
      open
      messages={messages}
      loading={loading}
      replyingId={replyingId}
      error={error}
      onRefresh={loadMessages}
      onReply={handleReply}
      className={className}
    />
  );
}

export default DispatchMailboxDockSection;
