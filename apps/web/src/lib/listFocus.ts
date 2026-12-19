import type { KeyboardEvent } from 'react';

/** Move focus without choosing an item. Activation is left to the native button. */
export function moveListFocus(
  event: KeyboardEvent<HTMLElement>,
  selector: string,
  wrap = true,
) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
  const key = event.key;
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return;
  const entries = [...event.currentTarget.querySelectorAll<HTMLElement>(selector)]
    .filter(el => !el.matches(':disabled') && el.getClientRects().length);
  const start = entries.findIndex(el => el === event.target);
  if (start < 0) return;
  event.preventDefault();
  event.stopPropagation();
  const next = key === 'Home' ? 0 : key === 'End' ? entries.length - 1 :
    start + (key === 'ArrowDown' ? 1 : -1);
  const index = wrap ? (next + entries.length) % entries.length : Math.max(0, Math.min(next, entries.length - 1));
  entries[index].focus();
}
