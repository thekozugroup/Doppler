/**
 * Puts keyboard focus on the page content. Used when the control that held
 * focus has just been removed (a dismissed message, a deleted row), so the
 * next Tab continues from the content and not from the top of the document.
 */
export function focusContent() {
  document.getElementById('content')?.focus()
}
