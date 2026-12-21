import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './ConfirmDialog.css';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
  pending?: boolean;
  /** Announced while `pending`, e.g. what the user is waiting for. */
  pendingMessage?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Accessible confirmation for destructive or irreversible actions: modal alertdialog rendered over an inert page,
 * focus starts on Cancel, Tab stays inside (also while both buttons are disabled during `pending`),
 * Escape cancels and focus returns to the element that opened it.
 */
export function ConfirmDialog({ open, title, children, confirmLabel, cancelLabel = 'Cancel', tone = 'default', pending = false, pendingMessage, onConfirm, onCancel }: ConfirmDialogProps) {
  const titleId = useId();
  const bodyId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const host = panel.current?.parentElement;
    const background = [...document.body.children]
      .filter((element): element is HTMLElement => element instanceof HTMLElement && element !== host && !element.hasAttribute('inert'));
    background.forEach(element => element.setAttribute('inert', ''));
    const contain = (event: FocusEvent) => {
      const node = panel.current;
      if (node && event.target instanceof Node && !node.contains(event.target)) node.focus();
    };
    document.addEventListener('focusin', contain);
    cancel.current?.focus();
    return () => {
      document.removeEventListener('focusin', contain);
      background.forEach(element => element.removeAttribute('inert'));
      opener?.focus();
    };
  }, [open]);

  // Disabling the focused button drops focus to <body>; keep it on the dialog so keys still reach it.
  useEffect(() => {
    if (open && pending) panel.current?.focus();
  }, [open, pending]);

  if (!open) return null;

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      if (!pending) onCancel();
      return;
    }
    if (event.key !== 'Tab' || !panel.current) return;
    const focusable = [...panel.current.querySelectorAll<HTMLElement>('button:not([disabled])')];
    if (!focusable.length) { event.preventDefault(); panel.current.focus(); return; }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (active === panel.current) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
    else if (event.shiftKey && active === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus(); }
  };

  return createPortal(<div className="confirm-dialog__backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !pending) onCancel(); }}>
    <div ref={panel} className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={bodyId}
      aria-busy={pending || undefined} tabIndex={-1} onKeyDown={onKeyDown}>
      <h2 id={titleId} className="confirm-dialog__title">{title}</h2>
      <div id={bodyId} className="confirm-dialog__body">{children}</div>
      <div className="confirm-dialog__actions">
        <button ref={cancel} type="button" className="scoring-admin__btn scoring-admin__btn--secondary" disabled={pending} onClick={onCancel}>{cancelLabel}</button>
        <button type="button" className={`scoring-admin__btn ${tone === 'danger' ? 'scoring-admin__btn--danger' : 'scoring-admin__btn--primary'}`}
          disabled={pending} aria-busy={pending} onClick={onConfirm}>
          {pending ? 'Working…' : confirmLabel}
        </button>
      </div>
      {pending && pendingMessage && <p className="confirm-dialog__status" role="status">{pendingMessage}</p>}
    </div>
  </div>, document.body);
}
