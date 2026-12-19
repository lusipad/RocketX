import { ArrowLeft, ArrowRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { useUI } from '../stores/ui';

type UI = ReturnType<typeof useUI.getState>;
type Location = { module: UI['module']; view?: UI['butlerView'] };
const locationOf = (s: UI): Location => ({
  module: s.module, view: s.module === 'butler-view' ? s.butlerView : undefined,
});

// Keep a short per-account history of views. Going back never replays a command or opens a thread.
export default function WorkspaceHistory() {
  const t = useT();
  const entries = useRef([locationOf(useUI.getState())]);
  const cursor = useRef(0);
  const [, update] = useState(0);
  useEffect(() => useUI.subscribe(state => {
    const current = entries.current[cursor.current];
    const next = locationOf(state);
    if (current.module === next.module && current.view === next.view) return;
    entries.current = [...entries.current.slice(0, cursor.current + 1), next].slice(-32);
    cursor.current = entries.current.length - 1;
    update(v => v + 1);
  }), []);
  const jump = (offset: number) => {
    const target = entries.current[cursor.current + offset];
    if (!target) return;
    cursor.current += offset;
    if (target.view) useUI.getState().setButlerView(target.view);
    else useUI.getState().setModule(target.module);
    update(v => v + 1);
  };
  return <div className="workspace-travel">
    <button type="button" title={t('nav.workspace.previous')} disabled={!cursor.current} onClick={() => jump(-1)}>
      <ArrowLeft size={17} />
    </button>
    <button type="button" title={t('nav.workspace.next')} disabled={cursor.current >= entries.current.length - 1} onClick={() => jump(1)}>
      <ArrowRight size={17} />
    </button>
  </div>;
}
