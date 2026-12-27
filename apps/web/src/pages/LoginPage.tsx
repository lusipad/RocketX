import { useRef, useState, type FormEvent } from 'react';
import { ArrowRight, Bot, Building2, Eye, EyeOff, Loader2, Rocket, SquareKanban } from 'lucide-react';
import { useT } from '../i18n';
import { useAuth } from '../stores/auth';
import { useUI } from '../stores/ui';
import { getServerBase, isTauri, setServerBase } from '../lib/client';
import type { LoginFailureDisplay } from '../lib/loginDiagnostic';
import { probeRocketChat, writeLoginDiagnostic } from '../lib/loginDiagnostic';
import {
  loadFirstRunState,
  shouldShowFirstRun,
} from '../lib/firstRun';
import { loadWorkspaceSource } from '../lib/workspaceConfig';
import FirstRunPage from './FirstRunPage';
import LanguageSelector from '../components/LanguageSelector';

function LoginError({ failure }: { failure: LoginFailureDisplay }) {
  return (
    <div role="alert" className="mt-2 text-xs leading-relaxed text-danger [overflow-wrap:anywhere]">
      <p className="font-medium">{failure.summary}</p>
      {failure.detail && <p className="mt-0.5 text-ink-2">{failure.detail}</p>}
    </div>
  );
}

export default function LoginPage({ embedded = false }: { embedded?: boolean } = {}) {
  const t = useT();
  const { status, error, login, enterLocalMode } = useAuth();
  const setModule = useUI((s) => s.setModule);
  const setButlerView = useUI((s) => s.setButlerView);
  const [server, setServer] = useState(
    () =>
      getServerBase() ||
      (import.meta.env.VITE_ROCKETCHAT_URL as string | undefined) ||
      (isTauri ? 'http://localhost:3300' : ''),
  );
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const serverRef = useRef<HTMLInputElement>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [serverError, setServerError] = useState<LoginFailureDisplay | null>(null);
  const [checking, setChecking] = useState(false);
  const [firstRun, setFirstRun] = useState(() => {
    const storage = typeof localStorage === 'undefined' ? undefined : localStorage;
    const firstRunState = loadFirstRunState(storage);
    const workspaceSource = loadWorkspaceSource();
    if (embedded) {
      return firstRunState === 'pending';
    }
    return shouldShowFirstRun({
      desktop: isTauri,
      serverUrl: getServerBase(),
      hasWorkspaceSource: !!workspaceSource,
      state: firstRunState,
    });
  });
  const [editServer, setEditServer] = useState(false);
  const busy = checking || status === 'authing';

  if (firstRun) {
    return (
      <div className={embedded ? 'flex min-w-0 flex-1 flex-col overflow-hidden' : 'h-full'}>
        <FirstRunPage
          onContinue={() => {
            setServer(getServerBase() || (isTauri ? 'http://localhost:3300' : ''));
            setFirstRun(false);
          }}
          onEnterLocal={() => {
            setFirstRun(false);
            if (embedded) {
              setModule('butler-view');
              return;
            }
            void enterLocalMode();
          }}
        />
      </div>
    );
  }

  const workspace = loadWorkspaceSource();
  const teamServer = !!workspace && !!getServerBase() && !editServer;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setShowPassword(false);
    const trimmed = server.trim();
    if (isTauri && !trimmed) {
      serverRef.current?.focus();
      setServerError({
        kind: 'invalid_address',
        stage: 'probe',
        summary: t('auth.login.desktopServerRequired'),
        detail: null,
        diagnostic: 'stage=probe kind=invalid_address detail=missing server base',
      });
      return;
    }
    if (trimmed) {
      try {
        const url = new URL(trimmed);
        if (!url.hostname || !['http:', 'https:'].includes(url.protocol)) throw new Error();
      } catch {
        serverRef.current?.focus();
        setServerError({
          kind: 'invalid_address',
          stage: 'probe',
          summary: t('auth.login.invalidServerUrl'),
          detail: null,
          diagnostic: 'stage=probe kind=invalid_address detail=client-side URL validation failed',
        });
        return;
      }
    }
    setServerError(null);
    setServerBase(trimmed);
    setChecking(true);
    try {
      await probeRocketChat(trimmed);
    } catch (err) {
      setServerError(await writeLoginDiagnostic(err, 'probe'));
      setChecking(false);
      return;
    }
    setChecking(false);
    await login(username, password);
  };

  return (
    <main className="rx-connect flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-surface-3 text-ink">
      <header className="flex shrink-0 flex-wrap items-center justify-end gap-2 px-5 py-3">
        {isTauri && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setShowPassword(false);
              setFirstRun(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs text-ink-2 hover:bg-fill-hover hover:text-ink"
          >
            <Building2 size={14} aria-hidden="true" />
            {t('auth.login.teamConfig')}
          </button>
        )}
        <LanguageSelector variant="compact" />
      </header>
      <div className="rx-connect-card m-auto w-[calc(100%-2rem)] max-w-[448px]">
        <header className="mb-6 text-center">
          <Rocket className="mx-auto mb-3 size-14 rounded-2xl bg-(--action-bg) p-3 text-(color:--action-fg) shadow-card" size={35} strokeWidth={1.55} aria-hidden="true" />
          <h1 className="text-2xl font-semibold tracking-tight">RocketChat X</h1>
          <p className="mt-1.5 text-sm text-ink-2">
            {embedded ? t('auth.login.embeddedSubtitle') : t('auth.login.tagline')}
          </p>
        </header>

        <form onSubmit={onSubmit} aria-busy={busy} className="space-y-4">
          <div>
            {teamServer ? (
              <div className="flex items-center gap-3 rounded-xl bg-surface-2 p-3">
                <Building2 size={19} className="shrink-0 text-ink-2" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{workspace.name || t('auth.workspace.defaultTitle')}</p>
                  <p className="truncate text-xs text-ink-2" title={getServerBase()}>{getServerBase()}</p>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setEditServer(true);
                    setServerError(null);
                    requestAnimationFrame(() => serverRef.current?.select());
                  }}
                  className="shrink-0 rounded-md px-2 py-1 text-xs text-ink-2 hover:bg-fill-hover hover:text-ink"
                >
                  {t('auth.login.changeServer')}
                </button>
              </div>
            ) : (
              <>
                <label className="rx-connect-label" htmlFor="rx-login-server">{t('auth.login.serverUrlLabel')}</label>
                <input
                  ref={serverRef}
                  id="rx-login-server"
                  value={server}
                  disabled={busy}
                  onChange={(e) => {
                    setServer(e.target.value);
                    setServerError(null);
                  }}
                  autoComplete="url"
                  inputMode="url"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-invalid={serverError ? true : undefined}
                  className="rx-connect-input"
                  placeholder={isTauri ? 'https://chat.example.com' : t('auth.login.serverUrlWebPlaceholder')}
                />
              </>
            )}
            {serverError && <LoginError failure={serverError} />}
          </div>
          <div>
            <label className="rx-connect-label" htmlFor="rx-login-user">{t('auth.login.usernameLabel')}</label>
            <input
              id="rx-login-user"
              value={username}
              disabled={busy}
              onChange={(e) => setUsername(e.target.value)}
              autoFocus={!embedded}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              className="rx-connect-input"
              placeholder={t('auth.login.usernamePlaceholder')}
            />
          </div>
          <div>
            <label className="rx-connect-label" htmlFor="rx-login-password">{t('auth.login.passwordLabel')}</label>
            <div
              className="relative"
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) setShowPassword(false);
              }}
            >
              <input
                id="rx-login-password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                disabled={busy}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => setCapsLock(e.getModifierState('CapsLock'))}
                onKeyUp={(e) => setCapsLock(e.getModifierState('CapsLock'))}
                onBlur={() => setCapsLock(false)}
                autoComplete="current-password"
                autoCapitalize="none"
                spellCheck={false}
                className="rx-connect-input"
                placeholder={t('auth.login.passwordPlaceholder')}
              />
              <button
                type="button"
                disabled={busy}
                aria-label={showPassword ? t('auth.login.hidePassword') : t('auth.login.showPassword')}
                title={showPassword ? t('auth.login.hidePassword') : t('auth.login.showPassword')}
                onMouseDown={(e) => {
                  if (document.activeElement?.id === 'rx-login-password') e.preventDefault();
                }}
                onClick={() => setShowPassword((value) => !value)}
                className="absolute inset-y-0 right-1.5 my-auto grid size-8 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink"
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            {capsLock && <p role="status" className="mt-1.5 text-xs text-ink-2">{t('auth.login.capsLock')}</p>}
          </div>
          {error && !serverError && <LoginError failure={error} />}
          <button
            type="submit"
            disabled={busy || !username || !password}
            className="rx-connect-action"
          >
            {busy && <Loader2 className="animate-spin" size={16} aria-hidden="true" />}
            {checking ? t('auth.login.checkingServer') : status === 'authing' ? t('auth.login.signingIn') : t('auth.login.submit')}
            {!busy && <ArrowRight size={16} aria-hidden="true" />}
          </button>
        </form>

        <footer className="mt-6 border-t border-line pt-4 text-center">
          {embedded ? (
            <>
              <p className="text-xs text-ink-2">{t('auth.login.embeddedLocalHint')}</p>
              <div className="mt-2 flex flex-wrap justify-center gap-x-1">
                <button type="button" disabled={busy} onClick={() => setModule('butler-view')} className="rx-connect-link">
                  <Bot size={15} aria-hidden="true" />
                  {t('auth.login.useButler')}
                </button>
                <button type="button" disabled={busy} onClick={() => setButlerView('kanban')} className="rx-connect-link">
                  <SquareKanban size={15} aria-hidden="true" />
                  {t('auth.login.openKanban')}
                </button>
              </div>
            </>
          ) : (
            <>
              <button type="button" disabled={busy} onClick={() => void enterLocalMode()} className="rx-connect-link">
                {t('auth.login.useLocally')}
              </button>
              <p className="mt-1 text-xs text-ink-2">{t('auth.login.localHint')}</p>
            </>
          )}
        </footer>
      </div>
    </main>
  );
}
