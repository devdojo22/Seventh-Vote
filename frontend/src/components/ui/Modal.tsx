import { useEffect, useRef, type ReactNode } from 'react';
import { FOCUSABLE, initialFocusTarget, trapTab } from './focus-trap';

type ModalVariant = 'drawer' | 'dialog';

const OVERLAY_CLASSES: Record<ModalVariant, string> = {
  drawer: 'justify-end',
  dialog: 'items-end justify-center sm:items-center sm:p-6',
};

const PANEL_CLASSES: Record<ModalVariant, string> = {
  drawer:
    'h-full w-full max-w-[720px] animate-slide-in-right overflow-y-auto bg-paper sm:mr-3 sm:rounded-r-panel',
  dialog:
    'max-h-[100dvh] w-full max-w-[560px] overflow-hidden rounded-t-2xl bg-white sm:max-h-[calc(100dvh-3rem)] sm:rounded-2xl',
};

interface ModalProps {
  labelledBy: string;
  onClose: () => void;
  variant?: ModalVariant;
  focusKey?: string;
  children: ReactNode;
}

export function Modal({ labelledBy, onClose, variant = 'dialog', focusKey, children }: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const focusedKey = useRef(focusKey);

  useEffect(() => {
    const panel = panelRef.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== 'Tab' || !panel) return;
      const active = document.activeElement;
      const dialog = active?.closest('[aria-modal="true"]');
      if (dialog && dialog !== panel) return;
      const target = trapTab([...panel.querySelectorAll<HTMLElement>(FOCUSABLE)], {
        active,
        activeInside: active !== null && panel.contains(active),
        backwards: e.shiftKey,
      });
      if (target) {
        e.preventDefault();
        target.focus();
      }
    };

    document.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (panel) initialFocusTarget<HTMLElement>(panel)?.focus();

    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
      opener?.focus();
    };
  }, [onClose]);

  useEffect(() => {
    if (focusedKey.current === focusKey) return;
    focusedKey.current = focusKey;
    const panel = panelRef.current;
    if (panel) initialFocusTarget<HTMLElement>(panel)?.focus();
  }, [focusKey]);

  return (
    <div
      className={`fixed inset-0 z-50 flex animate-fade-in bg-navy/50 backdrop-blur-sm ${OVERLAY_CLASSES[variant]}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        className={`flex flex-col shadow-elevated ${PANEL_CLASSES[variant]}`}
      >
        {children}
      </div>
    </div>
  );
}

export const MODAL_CLOSE_BUTTON_CLASS =
  'grid size-9 shrink-0 cursor-pointer place-items-center rounded-full transition-colors focus-visible:ring-2 focus-visible:ring-navy focus-visible:outline-none';
