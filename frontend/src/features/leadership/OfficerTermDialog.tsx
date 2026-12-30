import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { z } from 'zod';
import { Button } from '@/components/ui/Button';
import { CONTROL_CLASS, ErrorMessage, Field } from '@/components/ui/Field';
import { CloseIcon } from '@/components/ui/icons';
import { Modal, MODAL_CLOSE_BUTTON_CLASS } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { describedBy } from '@/lib/aria';
import {
  formatTerm,
  OFFICE_LABELS,
  OFFICES,
  overlappingTerm,
  type OfficerTerm,
} from './council-leadership';
import { describeOfficerError } from './officer-errors';

export interface MemberOption {
  id: string;
  name: string;
  district: string;
}

const formSchema = z
  .object({
    office: z.enum(OFFICES),
    memberId: z.string().min(1, 'Choose a member.'),
    title: z
      .string()
      .trim()
      .min(1, 'Enter how the banner should name this office.')
      .max(60, 'Keep it under 60 characters.'),
    start: z.string(),
    end: z.string(),
    sourceLabel: z.string().trim().max(200, 'Keep it under 200 characters.'),
    sourceUrl: z
      .string()
      .trim()
      .refine(
        (v) => v === '' || /^https?:\/\/\S+$/i.test(v),
        'Enter a full link starting with http:// or https://.',
      ),
  })
  .refine((v) => v.start !== '', { path: ['start'], message: 'Enter when the term starts.' })
  .refine((v) => v.end === '' || v.start === '' || v.end >= v.start, {
    path: ['end'],
    message: 'The term can’t end before it starts.',
  });

type FormValues = z.infer<typeof formSchema>;

const OFFICE_OPTIONS = OFFICES.map((office) => ({ value: office, label: OFFICE_LABELS[office] }));

interface OfficerTermDialogProps {
  term: OfficerTerm | null;
  terms: readonly OfficerTerm[];
  members: readonly MemberOption[];
  onSave: (term: OfficerTerm) => Promise<void>;
  onClose: () => void;
}

export function OfficerTermDialog({
  term,
  terms,
  members,
  onSave,
  onClose,
}: OfficerTermDialogProps) {
  const [formError, setFormError] = useState<string | null>(null);
  const {
    register,
    control,
    handleSubmit,
    setValue,
    getValues,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      office: term?.office ?? 'chair',
      memberId: term?.memberId ?? '',
      title: term?.title ?? OFFICE_LABELS.chair,
      start: term?.start ?? '',
      end: term?.end ?? '',
      sourceLabel: term?.sourceLabel ?? '',
      sourceUrl: term?.sourceUrl ?? '',
    },
  });

  const onValid = async (values: FormValues) => {
    setFormError(null);
    const member = members.find((m) => m.id === values.memberId);
    const next: OfficerTerm = {
      id: term?.id ?? '',
      office: values.office,
      memberId: values.memberId,
      memberName: member?.name ?? term?.memberName ?? values.memberId,
      memberArchived: term?.memberId === values.memberId && term.memberArchived,
      title: values.title,
      start: values.start || null,
      end: values.end || null,
      sourceLabel: values.sourceLabel,
      sourceUrl: values.sourceUrl,
    };
    const clash = overlappingTerm(terms, next);
    if (clash) {
      setFormError(
        `${clash.memberName} already holds ${OFFICE_LABELS[clash.office]} for ${formatTerm(clash)}. Change the dates so the terms don’t overlap.`,
      );
      return;
    }
    try {
      await onSave(next);
    } catch (error) {
      setFormError(describeOfficerError(error));
    }
  };

  const heading = term ? 'Edit officer term' : 'Add officer';
  const err = (name: keyof FormValues) => errors[name]?.message;
  const aria = (name: keyof FormValues, hint = false) => ({
    'aria-invalid': Boolean(errors[name]),
    'aria-describedby': describedBy(
      hint && `officer-${name}-hint`,
      err(name) && `officer-${name}-error`,
    ),
  });

  const memberOptions = [
    { value: '', label: 'Choose a member…' },
    ...members.map((m) => ({
      value: m.id,
      label: m.district ? `${m.name} · ${m.district}` : m.name,
    })),
  ];

  return (
    <Modal labelledBy="officer-dialog-title" onClose={onClose}>
      <form
        noValidate
        className="grid gap-5 overflow-y-auto p-5 sm:p-6"
        onSubmit={(e) => void handleSubmit(onValid)(e)}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="officer-dialog-title" className="font-display text-xl font-bold text-navy">
              {heading}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              One holder per office at a time. Leave the end date empty for an ongoing title.
            </p>
          </div>
          <button
            type="button"
            className={`${MODAL_CLOSE_BUTTON_CLASS} text-muted hover:bg-paper hover:text-navy`}
            aria-label="Close"
            onClick={onClose}
          >
            <CloseIcon className="size-4.5" />
          </button>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="officer-office" label="Office">
            <Controller
              control={control}
              name="office"
              render={({ field }) => (
                <Select
                  id="officer-office"
                  data-autofocus
                  options={OFFICE_OPTIONS}
                  value={field.value}
                  onChange={(office) => {
                    field.onChange(office);
                    const title = getValues('title');
                    if (Object.values(OFFICE_LABELS).includes(title)) {
                      setValue('title', OFFICE_LABELS[office]);
                    }
                  }}
                  onBlur={field.onBlur}
                  buttonRef={field.ref}
                />
              )}
            />
          </Field>

          <Field id="officer-memberId" label="Member" error={err('memberId')} required>
            <Controller
              control={control}
              name="memberId"
              render={({ field }) => (
                <Select
                  id="officer-memberId"
                  options={memberOptions}
                  value={field.value}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  buttonRef={field.ref}
                  {...aria('memberId')}
                />
              )}
            />
          </Field>
        </div>

        <Field
          id="officer-title"
          label="Shown as"
          hint="How the Chamber banner names the office, e.g. Chairwoman or Vice Chairman."
          error={err('title')}
          required
        >
          <input
            id="officer-title"
            className={CONTROL_CLASS}
            {...aria('title', true)}
            {...register('title')}
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="officer-start" label="Term starts" error={err('start')} required>
            <input
              id="officer-start"
              type="date"
              className={CONTROL_CLASS}
              {...aria('start')}
              {...register('start')}
            />
          </Field>
          <Field id="officer-end" label="Term ends" hint="Optional." error={err('end')}>
            <input
              id="officer-end"
              type="date"
              className={CONTROL_CLASS}
              {...aria('end', true)}
              {...register('end')}
            />
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            id="officer-sourceLabel"
            label="Source"
            hint="e.g. Council announcement, Dec 1, 2026."
            error={err('sourceLabel')}
          >
            <input
              id="officer-sourceLabel"
              className={CONTROL_CLASS}
              {...aria('sourceLabel', true)}
              {...register('sourceLabel')}
            />
          </Field>
          <Field
            id="officer-sourceUrl"
            label="Source link"
            hint="Optional."
            error={err('sourceUrl')}
          >
            <input
              id="officer-sourceUrl"
              type="url"
              inputMode="url"
              placeholder="https://"
              className={CONTROL_CLASS}
              {...aria('sourceUrl', true)}
              {...register('sourceUrl')}
            />
          </Field>
        </div>

        <ErrorMessage message={formError} />

        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={isSubmitting} aria-busy={isSubmitting}>
            {isSubmitting ? 'Saving…' : term ? 'Save changes' : 'Add officer'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
