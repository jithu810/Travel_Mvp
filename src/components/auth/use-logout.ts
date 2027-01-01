'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { clearUnsavedCopies } from '@/components/create/unsaved-changes';
import { createClient } from '@/lib/supabase/client';

/** Shared by the website's account menu and the phone profile's settings. */
export function useLogout(onDone?: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const router = useRouter();
  async function logout() {
    setBusy(true); setError('');
    try { const { error } = await createClient().auth.signOut(); if (error) throw error; clearUnsavedCopies(); onDone?.(); router.replace('/discover'); router.refresh(); }
    catch { setError('Logout failed. Please try again.'); }
    finally { setBusy(false); }
  }
  return { busy, error, logout };
}
