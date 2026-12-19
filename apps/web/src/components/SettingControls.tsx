import { createContext, useContext, useEffect, useId, useRef } from 'react';
import { Check } from 'lucide-react';

// The same controls can appear inside nested rows or stand alone in a panel.
const SettingLabel = createContext<{ labelId: string; hintId?: string } | null>(null);

// Resolve the search target when the matching row actually mounts, including
// preferences that need the server and sections loaded through Suspense.
export const SettingTarget = createContext<{ label: string } | null>(null);

export function Row({
  label,
  hint,
  children,
  inline,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
  inline?: boolean;
}) {
  const labelId = useId();
  const row = useRef<HTMLDivElement>(null);
  const target = useContext(SettingTarget);
  useEffect(() => {
    if (!row.current || target?.label !== label) return;
    row.current.scrollIntoView({ block: 'center', inline: 'nearest' });
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      row.current.animate?.([{ backgroundColor: 'var(--color-fill-active)' }, { backgroundColor: 'transparent' }], 900);
    }
  }, [target, label]);

  const hintId = hint ? `${labelId}-hint` : undefined;
  return (
    <div
      ref={row}
      role="group"
      aria-labelledby={labelId}
      aria-describedby={hintId}
      className={`preference-row border-b border-line py-4 last:border-b-0 ${inline ? 'flex items-center justify-between gap-5' : ''}`}
    >
      <div className={inline ? 'min-w-0' : 'mb-2.5'}>
        <div id={labelId} className="text-sm font-medium text-ink">{label}</div>
        {hint && <div id={hintId} className="mt-1 text-xs leading-relaxed text-ink-2">{hint}</div>}
      </div>
      <SettingLabel.Provider value={{ labelId, hintId }}>
        {inline ? <div className="max-w-[55%] shrink-0">{children}</div> : children}
      </SettingLabel.Provider>
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  disabled = false,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  label?: string;
}) {
  const row = useContext(SettingLabel);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-labelledby={label ? undefined : row?.labelId}
      aria-describedby={row?.hintId}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="preference-switch relative block h-6 w-10 shrink-0 rounded-full disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span className="absolute left-[3px] top-[3px] size-[18px] rounded-full shadow-sm" />
    </button>
  );
}

export function RadioGroup<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { key: T; label: string; hint?: string; disabled?: boolean }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map(({ key, label, hint, disabled = false }) => {
        const active = value === key;
        return (
          <button
            key={key}
            type="button"
            disabled={disabled}
            aria-pressed={active}
            onClick={() => onChange(key)}
            className={`preference-option relative rounded-lg border px-3 py-2 text-left text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${hint ? 'basis-48 grow' : ''}`}
          >
            <span className="flex items-center justify-between gap-2">
              <span className={active ? 'font-medium' : ''}>{label}</span>
              <Check size={15} className={active ? '' : 'invisible'} aria-hidden="true" />
            </span>
            {hint && <span className="mt-1 block text-xs text-ink-2">{hint}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function Slider({
  value,
  onChange,
  min = 0,
  max = 100,
  suffix = '',
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  suffix?: string;
}) {
  const row = useContext(SettingLabel);
  return (
    <div className="flex w-64 max-w-full items-center gap-3">
      <input
        type="range"
        aria-labelledby={row?.labelId}
        aria-describedby={row?.hintId}
        aria-valuetext={`${value}${suffix}`}
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-6 min-w-0 flex-1 cursor-pointer accent-ink"
      />
      <span className="w-12 shrink-0 text-right text-xs tabular-nums text-ink-2">
        {value}
        {suffix}
      </span>
    </div>
  );
}
