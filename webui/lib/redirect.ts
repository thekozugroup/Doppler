/**
 * The path to go to after signing in. Only a path on this site is accepted,
 * so a crafted link cannot send someone elsewhere: it must start with one
 * slash, and hold no backslash (browsers read `/\\host` as `//host`) and no
 * control character.
 */
export function safeNext(next: string): string {
  return /^\/(?![/\\])/.test(next) && !/[\\\u0000-\u001f]/.test(next) ? next : '/'
}
