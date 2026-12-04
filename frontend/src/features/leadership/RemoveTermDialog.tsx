import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { describeDossierError } from '@/features/dossiers/dossier-errors';
import { formatTerm, OFFICE_LABELS, type OfficerTerm } from './council-leadership';

interface RemoveTermDialogProps {
  term: OfficerTerm;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}

export function RemoveTermDialog({ term, onCancel, onConfirm }: RemoveTermDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const office = OFFICE_LABELS[term.office];

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (caught) {
      setError(describeDossierError(caught));
      setBusy(false);
    }
  };

  return (
    <Modal labelledBy="remove-term-title" onClose={onCancel}>
      <div className="grid gap-4 p-5 sm:p-6">
        <h2 id="remove-term-title" className="font-display text-xl font-bold text-navy">
          Remove {term.memberName}’s {office} term?
        </h2>
        <p className="text-sm leading-relaxed text-muted">
          <strong className="font-semibold text-ink">{formatTerm(term)}</strong>. The term leaves
          the officer list, and the Chamber banner won’t show it. If no one else holds {office} on
          that date, the office shows as “Not set”.
        </p>
        {error && (
          <p role="alert" className="text-xs font-semibold text-brick">
            {error}
          </p>
        )}
        <div className="flex flex-col gap-3 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onCancel} data-autofocus>
            Cancel
          </Button>
          <Button onClick={() => void confirm()} disabled={busy} aria-busy={busy}>
            {busy ? 'Removing…' : 'Remove term'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
