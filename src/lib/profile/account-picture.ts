import { createClient } from '@/lib/supabase/client';

const changedEvent = 'account-picture-changed';
const httpsImage = (value: unknown) => typeof value === 'string' && URL.canParse(value) && new URL(value).protocol === 'https:' ? value : null;

/** The signed-in user's own picture, else the one from Google, else null. Throws when the profile can't be read. */
export async function loadAccountPicture(userId: string): Promise<string | null> {
  const client = createClient();
  const { data, error } = await client.from('profiles').select('avatar_path').eq('id', userId).maybeSingle();
  if (error) throw error;
  const path = data?.avatar_path;
  if (path?.startsWith('profile-avatars/')) {
    const { data: signed, error: failed } = await client.storage.from('profile-avatars').createSignedUrl(path.slice('profile-avatars/'.length), 3600);
    if (failed) throw failed;
    return signed.signedUrl;
  }
  if (path) return httpsImage(path);
  const { data: { session } } = await client.auth.getSession();
  return session?.user.id === userId ? httpsImage(session.user.user_metadata.avatar_url) : null;
}

/** Tells the bottom bar to read the picture again after a profile change. */
export const accountPictureChanged = () => { window.dispatchEvent(new Event(changedEvent)); };
export function onAccountPictureChanged(listener: () => void) {
  window.addEventListener(changedEvent, listener);
  return () => window.removeEventListener(changedEvent, listener);
}
