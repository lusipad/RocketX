import { buildUiLanguageInstruction, t } from '../i18n';
import { buildButlerPstackPolicy, wrapButlerPolicy, type BotEngineKind, type ButlerPstackEntry } from '../lib/botProfiles';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { partnerPolicy, partnerRevision } from './partnerPrompt';

/** A selected partner replaces the default playbook, while Bot Home and permission boundaries stay in force. */
export async function butlerTurnPolicy(
  scope: string,
  pstack: ButlerPstackEntry | undefined,
  identity = '',
  reset = false,
  engine: BotEngineKind = 'pi_butler',
): Promise<string> {
  // Pi and Codex get this via thread developerInstructions. ACP has no such channel.
  const language = engine === 'acp' ? buildUiLanguageInstruction() : '';
  const context = [language, identity].filter(Boolean).join('\n\n');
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
    : language ? wrapButlerPolicy(language, identity) : identity;
}
