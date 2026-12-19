import type { KeyboardEvent } from 'react'

/** Move to the next editable control with Enter while preserving normal multiline and combobox behavior. */
export function handleEnterToNextField(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return

  const target = event.target
  if (!(target instanceof HTMLElement)) return
  if (target instanceof HTMLTextAreaElement || target.isContentEditable) return
  if (target.getAttribute('role') === 'combobox' || target.getAttribute('aria-expanded') === 'true') return
  if (target instanceof HTMLInputElement && ['button', 'checkbox', 'file', 'hidden', 'image', 'radio', 'reset', 'submit'].includes(target.type)) return

  const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
    'input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button[role="combobox"]:not([disabled]), [tabindex]:not([tabindex="-1"])'
  )).filter((element) => !element.hasAttribute('hidden') && element.getAttribute('aria-hidden') !== 'true' && element.getClientRects().length > 0)

  const currentIndex = controls.indexOf(target)
  const next = currentIndex >= 0 ? controls[currentIndex + 1] : undefined
  if (!next) return

  event.preventDefault()
  next.focus()
}
