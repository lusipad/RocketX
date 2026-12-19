import type { KeyboardEvent } from 'react';

// Left/right only move focus. Opening Triage can trigger a remote sync, so
// activation remains an explicit Enter/Space or click.
export function moveWorkControlFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
  const { key, currentTarget, target } = event;
  if (!(target instanceof HTMLButtonElement) || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return;
  const controls = [...currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    .filter(button => !button.closest('[inert]') && button.getClientRects().length);
  const index = controls.indexOf(target);
  if (index < 0) return;
  event.preventDefault();
  const next = key === 'Home' ? 0 : key === 'End' ? controls.length - 1
    : (index + (key === 'ArrowLeft' ? -1 : 1) + controls.length) % controls.length;
  controls[next].focus({ preventScroll: true });
  controls[next].scrollIntoView({ inline: 'nearest', block: 'nearest' });
}

// Keep native buttons and normal Tab order. Extra arrow navigation skips
// collapsed sections and elements behind the detail pane.
export function moveWorkItemFocus(event: KeyboardEvent<HTMLElement>) {
  const { key, currentTarget, target } = event;
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
  if (!(target instanceof HTMLElement) || (key !== 'ArrowDown' && key !== 'ArrowUp')) return;
  const selector = currentTarget.classList.contains('work-first-groups')
    ? 'button[data-work-id]'
    : 'input[type="search"], li button';
  if (!target.matches(selector)) return;
  const controls = [...currentTarget.querySelectorAll<HTMLElement>(selector)]
    .filter(control => !control.closest('[inert]') && !control.matches(':disabled') && control.getClientRects().length);
  const index = controls.indexOf(target);
  if (index < 0) return;
  const next = controls[index + (key === 'ArrowUp' ? -1 : 1)];
  if (!next) return;
  event.preventDefault();
  next.focus({ preventScroll: true });
  next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
