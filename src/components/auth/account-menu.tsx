"use client";
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/client';
import { getSupabaseConfig } from '@/lib/env';
import { useLogout } from './use-logout';

export function AccountMenu({ onUserChange }: { onUserChange?: (userId: string | null)=>void }) {
  const [user, setUser] = useState<User | null>(null);
  const { busy, error, logout } = useLogout(() => { setUser(null); onUserChange?.(null); });
  const displayName = typeof user?.user_metadata.display_name === 'string' ? user.user_metadata.display_name : null;
  useEffect(() => {
    if (!getSupabaseConfig()) return;
    const client = createClient();
    let active = true;
    let latest: string | null | undefined; // The user in the newest auth event, once there is one.
    void client.auth.getUser().then(({ data, error }) => {
      // A late answer about another user, or a failed check, must not replace a newer auth event.
      const stale = data.user ? latest !== undefined && latest !== data.user.id : !!latest && ['AuthRetryableFetchError', 'AuthSessionMissingError'].includes(error?.name ?? '');
      if (active && !stale) { setUser(data.user); onUserChange?.(data.user?.id ?? null); }
    });
    const { data: { subscription } } = client.auth.onAuthStateChange((_event, session) => { latest = session?.user.id ?? null; if (active) { setUser(session?.user || null); onUserChange?.(session?.user.id ?? null); } });
    return () => { active = false; subscription.unsubscribe(); };
  }, [onUserChange]);
  return <div className="flex min-w-0 max-w-[60vw] flex-wrap items-center justify-end gap-2 text-sm wide:max-w-64">
    <Link href={user ? '/profile' : '/login'} aria-label={user ? 'Your profile' : 'Login / Profile'} className="inline-flex min-h-11 min-w-0 max-w-32 items-center rounded-full border border-line px-4 wide:max-w-40"><span className="truncate">{user ? displayName || 'Profile' : 'Login'}</span></Link>
    {user && <button disabled={busy} className="min-h-11 px-3 underline disabled:opacity-60" onClick={logout}>{busy ? 'Logging out…' : 'Logout'}</button>}
    {error && <p role="alert" className="text-danger">{error}</p>}
  </div>;
}
