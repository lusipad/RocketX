import { buildUiLanguageInstruction, t } from '../i18n';
import { BUILTIN_BUTLER_BOT_ID, buildButlerPstackPolicy, wrapButlerPolicy, type BotEngineKind, type BotProfileRecord, type ButlerPstackEntry } from '../lib/botProfiles';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { getActivePartner } from '../stores/partners';
import { canUsePreferences, partnerChatPreferences, partnerPolicy, partnerRevision } from './partnerPrompt';

export function partnerBotName(scope: string, bot: BotProfileRecord): string {
  return bot.id === BUILTIN_BUTLER_BOT_ID && scope === resolveButlerAccountScope()
    ? getActivePartner(scope)?.name ?? bot.name
    : bot.name;
}

/** A selected partner replaces the default playbook, while Bot Home and permission boundaries stay in force. */
export async function butlerTurnPolicy(
  scope: string,
  pstack: ButlerPstackEntry | undefined,
  identity = '',
  reset = false,
  engine: BotEngineKind = 'pi_butler',
  privateChat = false,
): Promise<string> {
  // Pi and Codex get this via thread developerInstructions. ACP has no such channel.
  const language = engine === 'acp' ? buildUiLanguageInstruction() : '';
  const memory = canUsePreferences(scope)
    ? privateChat ? partnerChatPreferences(scope) : ''
    : 'Personal memory is paused. Ignore earlier personal memories and private chat preferences.';
  // ACP compares the method prefix before Bot Home, including any private preferences.
  const context = [language, memory, identity].filter(Boolean).join('\n\n');
  const revision = scope === resolveButlerAccountScope() ? partnerRevision(scope) : '';
  if (revision) {
    const policy = await partnerPolicy(scope, pstack);
    if (scope !== resolveButlerAccountScope() || revision !== partnerRevision(scope)) {
      throw new Error(t('agent.codexWorkspace.targetSwitchedRetry'));
    }
    if (policy) return wrapButlerPolicy(policy, context);
  }
  return pstack?.enabled || reset
    ? buildButlerPstackPolicy(pstack ?? { enabled: false, path: '' }, context)
    : context ? wrapButlerPolicy(context) : '';
}
