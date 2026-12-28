import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Button } from '@/components/ui/Button';
import { CONTROL_CLASS, ErrorMessage, Field } from '@/components/ui/Field';
import { Modal } from '@/components/ui/Modal';
import { RadioPillGroup } from '@/components/ui/RadioPillGroup';
import { emailAddress } from '@/features/auth/auth-schema';
import { PREVIOUS_PRINCIPAL_OUTCOMES, type PreviousPrincipalOutcome } from '@/types/access';
import {
  archiveWorkspace,
  deleteWorkspace,
  designatePrincipal,
  type AdminWorkspace,
} from './access-api';
import { describeAccessError } from './access-errors';
import {
  PREVIOUS_PRINCIPAL_OUTCOME_DESCRIPTIONS,
  PREVIOUS_PRINCIPAL_OUTCOME_LABELS,
} from './access-labels';

const principalSchema = z.object({
  email: emailAddress('Enter an email address.'),
});
type PrincipalValues = z.infer<typeof principalSchema>;

export function DesignatePrincipalDialog({
  workspace,
  onClose,
  onDone,
}: {
  workspace: AdminWorkspace;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<PrincipalValues>({
    resolver: zodResolver(principalSchema),
    defaultValues: { email: '' },
  });

  const [previousPrincipal, setPreviousPrincipal] = useState<PreviousPrincipalOutcome>('REMOVE');

  const onValid = async ({ email }: PrincipalValues) => {
    setError(null);
    try {
      const result = await designatePrincipal(workspace.id, email.toLowerCase(), previousPrincipal);
      onDone(result.status === 'transferred' ? 'Principal changed' : 'Principal invitation sent');
    } catch (caught) {
      setError(describeAccessError(caught));
    }
  };

  return (
    <Modal labelledBy="designate-principal-title" onClose={onClose}>
      <form
        noValidate
        className="grid gap-4 p-5 sm:p-6"
        onSubmit={(e) => void handleSubmit(onValid)(e)}
      >
        <h2 id="designate-principal-title" className="font-display text-xl font-bold text-navy">
          {workspace.principal ? 'Transfer the Principal role' : 'Designate the Principal'}
        </h2>
        <p className="text-sm leading-relaxed text-muted">
          A workspace has exactly one Principal. If this person is already a member of{' '}
          <strong className="text-navy">{workspace.name}</strong>, they become Principal now.
          Otherwise they’re emailed an invitation, and the change happens when they accept it
          {workspace.principal ? '; until then the current Principal stays in place' : ''}.
        </p>
        {workspace.principal && (
          <div className="grid gap-1.5">
            <RadioPillGroup
              legend={`Current Principal (${workspace.principal.name ?? workspace.principal.email})`}
              name="previous-principal"
              options={PREVIOUS_PRINCIPAL_OUTCOMES.map((value) => ({
                value,
                label: PREVIOUS_PRINCIPAL_OUTCOME_LABELS[value],
              }))}
              value={previousPrincipal}
              onChange={setPreviousPrincipal}
            />
            <p className="text-xs leading-relaxed text-muted">
              {PREVIOUS_PRINCIPAL_OUTCOME_DESCRIPTIONS[previousPrincipal]}
            </p>
          </div>
        )}
        <Field id="principal-email" label="Email address" error={errors.email?.message}>
          <input
            id="principal-email"
            type="email"
            inputMode="email"
            autoComplete="off"
            data-autofocus
            className={CONTROL_CLASS}
            aria-invalid={Boolean(errors.email)}
            aria-describedby={errors.email ? 'principal-email-error' : undefined}
            {...register('email')}
          />
        </Field>
        <ErrorMessage message={error} />
        <div className="flex flex-col gap-3 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={isSubmitting} aria-busy={isSubmitting}>
            {isSubmitting ? 'Saving…' : 'Confirm'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function ArchiveWorkspaceDialog({
  workspace,
  onClose,
  onDone,
}: {
  workspace: AdminWorkspace;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await archiveWorkspace(workspace.id);
      onDone('Workspace moved to the archive box');
    } catch (caught) {
      setError(describeAccessError(caught));
      setBusy(false);
    }
  };

  return (
    <Modal labelledBy="archive-workspace-title" onClose={onClose}>
      <div className="grid gap-4 p-5 sm:p-6">
        <h2 id="archive-workspace-title" className="font-display text-xl font-bold text-navy">
          Archive {workspace.name}?
        </h2>
        <p className="text-sm leading-relaxed text-muted">
          It moves to the archive box. Members lose access immediately and nothing in the workspace
          can be changed. Its members, invitations and history are kept, and you can restore it at
          any time.
        </p>
        <ErrorMessage message={error} />
        <div className="flex flex-col gap-3 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} data-autofocus>
            Cancel
          </Button>
          <Button onClick={() => void confirm()} disabled={busy} aria-busy={busy}>
            {busy ? 'Archiving…' : 'Archive workspace'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export function DeleteWorkspaceDialog({
  workspace,
  onClose,
  onDone,
}: {
  workspace: AdminWorkspace;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [confirmSlug, setConfirmSlug] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const matches = confirmSlug.trim() === workspace.slug;

  const confirm = async () => {
    if (!matches) return;
    setBusy(true);
    setError(null);
    try {
      await deleteWorkspace(workspace.id, confirmSlug.trim());
      onDone('Workspace deleted');
    } catch (caught) {
      setError(describeAccessError(caught));
      setBusy(false);
    }
  };

  return (
    <Modal labelledBy="delete-workspace-title" onClose={onClose}>
      <form
        noValidate
        className="grid gap-4 p-5 sm:p-6"
        onSubmit={(e) => {
          e.preventDefault();
          void confirm();
        }}
      >
        <h2 id="delete-workspace-title" className="font-display text-xl font-bold text-navy">
          Permanently delete {workspace.name}?
        </h2>
        <p className="text-sm leading-relaxed text-muted">
          This cannot be undone. Its memberships, pending invitations, workspace data and audit
          history are deleted. Members’ accounts and their other workspaces are not affected. Only
          the workspace name, who deleted it and when are kept.
        </p>
        <Field id="delete-confirm-slug" label={`Type ${workspace.slug} to confirm`}>
          <input
            id="delete-confirm-slug"
            className={CONTROL_CLASS}
            autoComplete="off"
            spellCheck={false}
            data-autofocus
            value={confirmSlug}
            onChange={(e) => setConfirmSlug(e.target.value)}
          />
        </Field>
        <ErrorMessage message={error} />
        <div className="flex flex-col gap-3 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!matches || busy} aria-busy={busy}>
            {busy ? 'Deleting…' : 'Delete permanently'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
