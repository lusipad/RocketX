import { createContext } from 'react';
import { workspacePathKey } from '../codex/workspaceProfile';
import { useT } from '../i18n';
import { BUILTIN_BUTLER_BOT_ID, isDefaultBuiltinBotName } from '../lib/botProfiles';
import { useBotProfiles } from '../stores/botProfiles';
import { useCodexWorkspace } from '../stores/codexWorkspace';
import { useActivePartner, usePartnerShelf } from '../stores/partners';

// The browser and desktop seeded different emoji for the same chief.
export function isStockChiefEmoji(emoji?: string) {
  return !emoji || emoji === '🎩' || emoji === '🧭';
}

export function useChiefIdentity(scope: string) {
  const t = useT();
  const partner = useActivePartner(scope);
  const { style } = usePartnerShelf(scope);
  const chief = useBotProfiles(s => s.accountScope === scope
    ? s.bots.find(bot => bot.id === BUILTIN_BUTLER_BOT_ID) : undefined);
  return {
    name: partner?.name ?? (chief && !isDefaultBuiltinBotName(chief.name)
      ? chief.name : t('agent.bots.templates.butlerChief.name')),
    avatar: partner?.avatar ?? (chief && !isStockChiefEmoji(chief.avatarEmoji) ? chief.avatarEmoji : 'robot'),
    variant: style,
  };
}

export const ChiefSpeaker = createContext<ReturnType<typeof useChiefIdentity> | null>(null);

export function useThreadChief(scope: string, threadId?: string | null) {
  const chief = useChiefIdentity(scope);
  const boundBotId = useBotProfiles(s => {
    if (s.accountScope !== scope) return null;
    const bound = threadId ? s.bots.find(bot => bot.activeChatThreadId === threadId) : undefined;
    return bound?.id;
  });
  const activeBotId = useBotProfiles(s => s.accountScope === scope ? s.activeBotId : null);
  const isChief = useCodexWorkspace(state => {
    const thread = threadId ? state.threadStates[threadId] : null;
    if (thread?.backgroundWorker) return false;
    const owner = thread?.ownerBotId ?? boundBotId;
    if (owner) return owner === BUILTIN_BUTLER_BOT_ID;
    const root = thread?.workspaceRoot || state.workspaceRoot;
    return activeBotId === BUILTIN_BUTLER_BOT_ID && workspacePathKey(root) === workspacePathKey(state.butlerWorkspaceRoot);
  });
  return isChief ? chief : null;
}
