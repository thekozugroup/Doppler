/**
 * The path to go to after signing in. Only a path on this site is accepted,
 * so a crafted link cannot send someone elsewhere: it must start with one
 * slash, and hold no backslash (browsers read `/\\host` as `//host`) and no
 * control character.
 */
/**
 * Whether the session cookie is marked Secure. A browser drops a Secure cookie
 * sent over plain HTTP from any host but localhost, which would make sign-in
 * fail without a message on a home server reached as http://host:3000. So it
 * follows the scheme the browser really used: the configured public address,
 * or what the reverse proxy in front reports.
 */
export function secureCookie(baseUrl: string | undefined, forwardedProto: string | null): boolean {
  if (baseUrl) return baseUrl.trim().toLowerCase().startsWith('https:')
  return (forwardedProto || '').split(',')[0].trim().toLowerCase() === 'https'
}

export function safeNext(next: string): string {
  return /^\/(?![/\\])/.test(next) && !/[\\\u0000-\u001f]/.test(next) ? next : '/'
}
