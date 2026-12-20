/** Where to return after an administrator action: only paths inside /admin/ are honoured (no open redirects). */
export function adminBack(v: unknown, fallback: string): string {
  if (typeof v !== 'string' || v.length > 300 || !v.startsWith('/admin') || v.includes('\\') || /[\r\n\t]/.test(v) || v.startsWith('//')) return fallback;
  return v;
}
