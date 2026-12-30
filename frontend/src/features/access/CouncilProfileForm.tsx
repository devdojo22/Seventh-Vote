import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { CONTROL_CLASS, ErrorMessage, Field } from '@/components/ui/Field';
import { describedBy } from '@/lib/aria';
import { useAppStore } from '@/stores/app-store';
import { updateCouncilProfile, type WorkspaceSettings } from './access-api';
import { describeAccessError, isVersionConflict } from './access-errors';
import {
  councilProfileFormSchema,
  toCouncilProfile,
  toCouncilProfileFormValues,
  type CouncilProfileFormValues,
} from './council-profile-form';
import { SettingsConflict } from './SettingsConflict';

type FieldName = keyof CouncilProfileFormValues;

interface FieldSpec {
  name: FieldName;
  label: string;
  hint?: string;
  placeholder?: string;
  multiline?: boolean;
  wide?: boolean;
}

interface SectionSpec {
  title: string;
  description: string;
  fields: FieldSpec[];
}

const SECTIONS: SectionSpec[] = [
  {
    title: 'Council and data',
    description: 'Shown in the top bar, on the Chamber page and beside the Run button.',
    fields: [
      { name: 'termLabel', label: 'Term', placeholder: '2024–27', hint: 'Leave empty to hide.' },
      {
        name: 'snapshotLabel',
        label: 'Data snapshot label',
        placeholder: 'Research snapshot · Dec 3, 2026',
        hint: 'Empty: “Workspace dossiers”.',
      },
      {
        name: 'snapshotNote',
        label: 'Data snapshot note',
        placeholder: 'Runs against the Dec 3 public-record snapshot.',
        hint: 'Empty: “Runs against this workspace’s dossiers.”',
        wide: true,
      },
    ],
  },
  {
    title: 'Rules of Procedure document',
    description:
      'Listed first among the Methodology sources. Leave all three empty if there is none.',
    fields: [
      { name: 'documentName', label: 'Document name' },
      { name: 'documentLabel', label: 'Link text' },
      { name: 'documentUrl', label: 'Link', placeholder: 'https://', wide: true },
    ],
  },
  {
    title: 'Procedure notes',
    description:
      'Shown in the Session form, its results and the PDF brief. Empty notes are left out, or use neutral wording where one is always shown.',
    fields: [
      {
        name: 'oneShotTitle',
        label: 'Final-action warning: title',
        placeholder: 'One-shot stakes · Rule 39b',
      },
      {
        name: 'oneShotBody',
        label: 'Final-action warning: text',
        hint: 'Shown with results. Fill in both or neither.',
        multiline: true,
        wide: true,
      },
      { name: 'committeeReferralHint', label: 'Committee referral hint', multiline: true },
      { name: 'committeeChairHint', label: 'Committee chair hint', multiline: true },
      { name: 'attendanceNote', label: 'Attendance note', multiline: true },
      { name: 'consentNote', label: 'Consent item note', multiline: true },
    ],
  },
  {
    title: 'Research caveats',
    description: 'Listed with the limits on the Methodology page.',
    fields: [
      {
        name: 'sourceCaveats',
        label: 'Source caveats',
        hint: 'One per line, up to 10.',
        multiline: true,
      },
      { name: 'knownLimitations', label: 'Known limitations', multiline: true },
    ],
  },
];

export function CouncilProfileForm({
  settings,
  onSaved,
  onReload,
}: {
  settings: WorkspaceSettings;
  onSaved: (settings: WorkspaceSettings) => void;
  onReload: () => void;
}) {
  const showToast = useAppStore((s) => s.showToast);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<CouncilProfileFormValues>({
    resolver: zodResolver(councilProfileFormSchema),
    defaultValues: toCouncilProfileFormValues(settings.councilProfile),
  });

  const onValid = async (values: CouncilProfileFormValues) => {
    setError(null);
    setConflict(false);
    try {
      onSaved(await updateCouncilProfile(settings, toCouncilProfile(values)));
      showToast('Council profile saved');
    } catch (caught) {
      if (isVersionConflict(caught)) setConflict(true);
      else setError(describeAccessError(caught));
    }
  };

  const renderField = (field: FieldSpec) => {
    const id = `profile-${field.name}`;
    const fieldError = errors[field.name]?.message;
    const controlProps = {
      id,
      placeholder: field.placeholder,
      className: CONTROL_CLASS,
      'aria-invalid': Boolean(fieldError),
      'aria-describedby': describedBy(field.hint && `${id}-hint`, fieldError && `${id}-error`),
      ...register(field.name),
    };
    return (
      <Field
        key={field.name}
        id={id}
        label={field.label}
        hint={field.hint}
        error={fieldError}
        className={field.wide ? 'sm:col-span-2' : ''}
      >
        {field.multiline ? <textarea rows={3} {...controlProps} /> : <input {...controlProps} />}
      </Field>
    );
  };

  return (
    <Card>
      <form noValidate className="grid gap-6" onSubmit={(e) => void handleSubmit(onValid)(e)}>
        <div>
          <h2 className="font-display text-lg font-bold text-navy">Council profile</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            The text around this workspace’s simulations. Every member sees it; only you and
            platform administrators can change it. Leave everything empty to use neutral wording.
          </p>
        </div>

        {SECTIONS.map((section) => (
          <fieldset key={section.title} className="grid gap-3">
            <legend className="text-[13px] font-semibold text-navy">{section.title}</legend>
            <p className="-mt-1 text-xs leading-relaxed text-muted">{section.description}</p>
            <div className="grid gap-4 sm:grid-cols-2">{section.fields.map(renderField)}</div>
          </fieldset>
        ))}

        {conflict && <SettingsConflict onReload={onReload} />}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <Button type="submit" disabled={isSubmitting} aria-busy={isSubmitting}>
            {isSubmitting ? 'Saving…' : 'Save council profile'}
          </Button>
          <ErrorMessage message={error} />
        </div>
      </form>
    </Card>
  );
}
