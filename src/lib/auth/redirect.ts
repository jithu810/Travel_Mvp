const origin = 'https://journey.invalid';

/** Only paths on this site. URL parsers drop tabs and newlines, so `/<tab>/example.com` would leave it. */
export function safeNext(value: string | null | undefined) {
  if (!value || !value.startsWith('/') || /[\\\u0000-\u001f\u007f]/.test(value)) return '/profile';
  try { return new URL(value, origin).origin === origin ? value : '/profile'; }
  catch { return '/profile'; }
}
