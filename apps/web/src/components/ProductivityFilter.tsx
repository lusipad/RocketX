import { useRef } from 'react';
import { Search, X } from 'lucide-react';
import { useT } from '../i18n';

/** 列表和通讯录复用。方向键下移进入第一条可用结果。 */
export default function ProductivityFilter({ value, onChange, label }: {
  value: string;
  onChange: (value: string) => void;
  label: string;
}) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const clear = () => {
    onChange('');
    input.current?.focus();
  };
  return (
    <div className="organizer-filter">
      <Search size={15} aria-hidden="true" />
      <input
        ref={input}
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
          if (event.key === 'Escape' && value) {
            event.preventDefault();
            event.stopPropagation();
            clear();
          } else if (event.key === 'ArrowDown') {
            const first = event.currentTarget.closest('main')?.querySelector<HTMLElement>('[data-list-entry]:enabled');
            if (first) {
              event.preventDefault();
              first.focus();
            }
          }
        }}
      />
      {value && (
        <button type="button" onClick={clear} aria-label={t('pages.filter.clear')} title={t('pages.filter.clear')}>
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
