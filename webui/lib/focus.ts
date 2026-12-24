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

/**
 * For the check started at the bottom of a sync's changes. One that failed has
 * cleared them, with the button: the page goes to the reason under the
 * playlist's name, and focus to the Check now beside it. Not every browser
 * focuses a button that is tapped, so it is enough that nothing has focus.
 * Someone who has moved on to another control is left there.
 */
export function showCheckFailure() {
  requestAnimationFrame(() => {
    const reason = document.getElementById('sync-error')
    if (!reason || document.getElementById('decisions')) return restoreLostFocus()
    if (document.activeElement && document.activeElement !== document.body) return
    document.getElementById('check-now')?.focus({ preventScroll: true })
    reason.scrollIntoView({ block: 'center' })
  })
}
