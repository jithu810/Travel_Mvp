"use client";

import Image from 'next/image';
import { useEffect, useState, type ReactNode } from 'react';
import { loadAccountPicture, onAccountPictureChanged } from '@/lib/profile/account-picture';
import { useIsPhone } from '@/lib/use-phone';

/** The Account tab's picture, as in the app. Shows the icon until a picture has loaded, and when there is none. Give it the user id as key. */
export function AccountPicture({ userId, icon }: { userId: string; icon: ReactNode }) {
  const phone = useIsPhone();
  const [src, setSrc] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  useEffect(() => {
    if (!phone) return;
    let latest = 0;
    const load = () => {
      const attempt = ++latest;
      // A failed read keeps what is shown; an older answer never replaces a newer one.
      loadAccountPicture(userId).then(next => { if (attempt === latest) setSrc(next); }, () => {});
    };
    load();
    const stop = onAccountPictureChanged(load);
    return () => { latest = -1; stop(); };
  }, [phone, userId]);
  const ready = !!src && loaded === src;
  return <>
    {!ready && icon}
    {src && <Image key={src} src={src} alt="" width={24} height={24} unoptimized loading="eager" referrerPolicy="no-referrer" onLoad={() => setLoaded(src)} onError={() => setSrc(null)} className={ready ? 'h-6 w-6 rounded-full object-cover' : 'pointer-events-none absolute h-6 w-6 opacity-0'} />}
  </>;
}
