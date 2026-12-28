import { useEffect, useId, useRef, useState, type FocusEvent } from 'react';
import { CONTROL_CLASS } from '@/components/ui/Field';
import { ChevronDownIcon } from '@/components/ui/icons';
import { describeAccessError } from '@/features/access/access-errors';
import { ROLE_LABELS } from '@/features/access/access-labels';
import { changeWorkspace } from '@/features/auth/auth-session';
import { useCurrentUser } from '@/stores/auth-session-store';
import { ROLE_TONES } from './role-tones';

export function WorkspaceSwitcher({ inBar = false }: { inBar?: boolean }) {
  const user = useCurrentUser();
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const refocusAfterSwitch = useRef(false);
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = user.workspaces.find((w) => w.id === user.activeWorkspaceId);
  const wrapperClass = `min-w-0 ${inBar ? 'w-full sm:w-72' : 'mb-3'}`;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (switching || !refocusAfterSwitch.current) return;
    refocusAfterSwitch.current = false;
    if (document.activeElement === null || document.activeElement === document.body) {
      triggerRef.current?.focus();
    }
  }, [switching]);

  if (user.workspaces.length === 0 || (user.workspaces.length === 1 && active)) {
    return (
      <p
        className={`truncate rounded-xl border border-line bg-paper/60 px-3.5 py-2.5 text-[13px] font-semibold text-navy ${wrapperClass}`}
      >
        {active?.name ?? 'No workspace selected'}
      </p>
    );
  }

  const onChange = async (workspaceId: string) => {
    setOpen(false);
    triggerRef.current?.focus();
    if (workspaceId === user.activeWorkspaceId) return;
    refocusAfterSwitch.current = true;
    setSwitching(true);
    setError(null);
    try {
      await changeWorkspace(workspaceId);
    } catch (caught) {
      setError(describeAccessError(caught));
    } finally {
      setSwitching(false);
    }
  };

  const closeOnFocusOut = (e: FocusEvent<HTMLDivElement>) => {
    if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget))
      setOpen(false);
  };

  return (
    <div ref={rootRef} className={`grid gap-1.5 ${wrapperClass}`} onBlur={closeOnFocusOut}>
      <div className="relative">
        <button
          ref={triggerRef}
          type="button"
          data-workspace-switcher
          aria-label={`Active workspace: ${active?.name ?? 'none'}`}
          aria-expanded={open}
          aria-controls={listId}
          disabled={switching}
          onClick={() => setOpen((o) => !o)}
          className={`${CONTROL_CLASS} flex cursor-pointer items-center gap-2.5 text-left text-[13px] font-semibold disabled:cursor-wait disabled:opacity-60 ${
            open ? 'border-navy ring-4 ring-navy/8' : ''
          }`}
        >
          <span className="min-w-0 flex-1 truncate text-navy">
            {active?.name ?? 'Choose a workspace'}
          </span>
          <ChevronDownIcon
            className={`size-4 shrink-0 text-muted transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
          />
        </button>
        {open && (
          <ul
            id={listId}
            aria-label="Workspaces"
            className="absolute inset-x-0 top-full z-40 mt-1.5 grid max-h-72 animate-fade-in gap-0.5 overflow-y-auto rounded-xl bg-white p-1.5 shadow-elevated ring-1 ring-line"
          >
            {user.workspaces.map((w) => {
              const selected = w.id === user.activeWorkspaceId;
              return (
                <li key={w.id}>
                  <button
                    type="button"
                    aria-current={selected ? 'true' : undefined}
                    onClick={() => void onChange(w.id)}
                    className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-navy focus-visible:outline-none focus-visible:ring-inset ${
                      selected ? 'bg-paper' : 'hover:bg-paper focus-visible:bg-paper'
                    }`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-semibold text-navy">
                        {w.name}
                      </span>
                      <span
                        className={`flex items-center gap-1.5 text-[11px] font-semibold ${ROLE_TONES[w.role].text}`}
                      >
                        <span
                          aria-hidden="true"
                          className={`size-1.5 rounded-full ${ROLE_TONES[w.role].dot}`}
                        />
                        {ROLE_LABELS[w.role]}
                      </span>
                    </span>{' '}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {error && (
        <p role="alert" className="px-2 text-xs font-semibold text-brick">
          {error}
        </p>
      )}
    </div>
  );
}
