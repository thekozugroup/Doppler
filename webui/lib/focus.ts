/**
 * Puts keyboard focus on the page content. Used when the control that held
 * focus has just been removed (a dismissed message, a deleted row), so the
 * next Tab continues from the content and not from the top of the document.
 */
export function focusContent() {
  document.getElementById('content')?.focus()
}

/**
 * For an action whose button may be gone once it finishes, such as "Try again"
 * on a page that then loads. If focus was dropped, it goes to the page content.
 */
export function restoreLostFocus() {
  requestAnimationFrame(() => {
    if (!document.activeElement || document.activeElement === document.body) focusContent()
  })
}
