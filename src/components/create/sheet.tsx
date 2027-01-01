'use client';

import { useEffect, useRef, type KeyboardEvent, type ReactNode, type SyntheticEvent } from 'react';
import styles from './phone-editor.module.css';

/** A bottom sheet on the native modal dialog. Closing is always the caller's decision. */
export function Sheet({ title, onClose, children, footer, closeLabel = 'Close', busy = false, alert = false }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; closeLabel?: string; busy?: boolean; alert?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const trigger = document.activeElement, modal = dialog.current;
    modal?.showModal();
    return () => { modal?.close(); if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true }); };
  }, []);
  // Handled on keydown: browsers may close a dialog on a second Escape even when its cancel event is refused.
  function escape(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    const target = event.target as HTMLElement;
    // A nested pin dialog or an open suggestion list takes Escape first.
    if (target.closest('dialog') !== event.currentTarget) return;
    // The list closes itself; refusing the default keeps the sheet open.
    if (target.getAttribute('aria-expanded') === 'true') { event.preventDefault(); return; }
    event.preventDefault();
    if (!busy) onClose();
  }
  // A close the browser did on its own is treated as a request, so the dialog never disagrees with React.
  function closed(event: SyntheticEvent) {
    const modal = dialog.current;
    if (event.target !== modal || !modal || modal.open) return;
    modal.showModal();
    if (!busy) onClose();
  }
  return <dialog ref={dialog} onClose={closed} role={alert ? 'alertdialog' : undefined} aria-label={title} onKeyDown={escape} onCancel={event => { if (event.target !== event.currentTarget) return; event.preventDefault(); if (!busy) onClose(); }} className={styles.sheet}>
    <div className={styles.sheetHead}><h2>{title}</h2><button type="button" aria-label={closeLabel} disabled={busy} onClick={onClose}>×</button></div>
    <div className={styles.sheetBody}>{children}</div>
    {footer && <div className={styles.sheetFoot}>{footer}</div>}
  </dialog>;
}

export function Confirm({ title, message, confirm, cancel = 'Keep editing', onConfirm, onCancel }: { title: string; message: string; confirm: string; cancel?: string; onConfirm: () => void; onCancel: () => void }) {
  return <Sheet alert title={title} onClose={onCancel} footer={<div className={styles.pair}>
    <button type="button" className={styles.secondary} onClick={onCancel}>{cancel}</button>
    <button type="button" className={styles.primary} onClick={onConfirm}>{confirm}</button>
  </div>}><p className={styles.note}>{message}</p></Sheet>;
}
