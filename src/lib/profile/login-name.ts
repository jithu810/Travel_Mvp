/** The name from the login itself: typed at email sign-up (display_name), or sent by Google (full_name, name). */
export function loginName(metadata: Record<string, unknown> | null | undefined): string {
  for (const value of [metadata?.display_name, metadata?.full_name, metadata?.name]) {
    const name = typeof value === 'string' ? value.trim() : '';
    if (!name) continue;
    // At most 80, counted as the Edit profile field does, without cutting an emoji in half.
    let short = '';
    for (const character of name) { if (short.length + character.length > 80) break; short += character; }
    return short.trim();
  }
  return '';
}
