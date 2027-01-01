'use client';

import type { JourneyEditorState } from '@/components/journey/use-journey-editor';
import { TravelImage } from '@/components/ui/travel-image';
import { journeyPhotoAccept } from '@/lib/journey/optimize-image';
import styles from './phone-editor.module.css';

/** A photo uploads as soon as it is chosen, which saves the journey first. */
export function PhotoField({ editor, label, alt, path, onFile, onRemove }: { editor: JourneyEditorState; label: string; alt: string; path: string | null; onFile: (file: File) => void; onRemove: () => void }) {
  const source = editor.photo(path);
  return <div className={styles.field}>
    {source && <div className={styles.preview}><TravelImage key={source} src={source} alt={alt} sizes="(min-width: 640px) 520px, 100vw" /></div>}
    <label className={styles.file}>{path ? 'Change photo' : 'Choose photo'}
      <input type="file" accept={journeyPhotoAccept} aria-label={label} disabled={editor.busy} className="sr-only" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) onFile(file); }} />
    </label>
    <p className={styles.hint}>Photos up to 15 MB are prepared automatically. HEIC/HEIF needs browser support. Uploading saves your journey first.</p>
    {editor.photoStage && <p role="status" data-testid="photo-progress" className={styles.status}>{editor.photoStage === 'optimizing' ? 'Optimizing photo…' : 'Uploading photo…'} Keep this page open.</p>}
    {path && <button type="button" disabled={editor.busy} className={styles.textButton} onClick={onRemove}>Remove photo</button>}
  </div>;
}

/** Shown inside a sheet, which covers the editor's own messages. */
export function Feedback({ editor }: { editor: JourneyEditorState }) {
  const { error, message, conflict } = editor;
  return <>
    {error && <p role="alert" className={styles.alert}>{error}</p>}
    {conflict && <button type="button" className={styles.secondary} onClick={() => window.location.reload()}>Reload</button>}
    {message && <p role="status" className={styles.status}>{message}</p>}
  </>;
}

export const publishUpload = {
  title: 'Upload and publish changes?',
  message: 'This journey is already published. Adding a photo saves it first, so all your current changes become public.',
  confirm: 'Publish and upload',
};
