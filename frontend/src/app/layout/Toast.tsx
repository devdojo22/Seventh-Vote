import { AlertIcon, CheckCircleIcon } from '@/components/ui/icons';
import { useAppStore } from '@/stores/app-store';

export function Toast() {
  const toast = useAppStore((s) => s.toast);
  const error = toast?.tone === 'error';

  return (
    <div role="status" aria-live="polite">
      {toast && (
        <div
          className={`fixed bottom-20 left-1/2 z-50 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 animate-fade-in items-center gap-2.5 rounded-xl bg-navy px-4 py-3 text-[13px] font-medium text-white shadow-elevated lg:bottom-8 ${
            error ? 'ring-2 ring-brick' : ''
          }`}
        >
          {error ? (
            <AlertIcon className="size-4 shrink-0 text-brick-bg" />
          ) : (
            <CheckCircleIcon className="size-4 shrink-0 text-gold" />
          )}
          {toast.message}
        </div>
      )}
    </div>
  );
}
