import type { ReactNode } from 'react';
import {
  useFieldArray,
  type Control,
  type FieldErrors,
  type UseFormRegister,
  type UseFormRegisterReturn,
} from 'react-hook-form';
import { Card } from '@/components/ui/Card';
import { Checkbox } from '@/components/ui/Checkbox';
import { CONTROL_CLASS, Field, FieldError } from '@/components/ui/Field';
import { SMALL_BUTTON_CLASS } from '@/components/ui/link-classes';
import { CloseIcon, PlusIcon } from '@/components/ui/icons';
import { DOSSIER_LIMITS } from '@/types/dossier';
import type { DossierFormValues } from './dossier-form';

type Errors = FieldErrors<DossierFormValues>;

const REMOVE_BUTTON_CLASS =
  'grid size-8 shrink-0 cursor-pointer place-items-center rounded-lg text-muted transition-colors hover:bg-brick-bg hover:text-brick focus-visible:ring-2 focus-visible:ring-navy focus-visible:outline-none';

export function FormSection({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card className="grid gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="font-display text-lg font-bold text-navy">{title}</h2>
          {description && <p className="mt-1 text-xs leading-relaxed text-muted">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </Card>
  );
}

function describedBy(id: string, hint?: string, error?: string): string | undefined {
  return (
    [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined
  );
}

export function TextField({
  id,
  label,
  registration,
  error,
  hint,
  required,
  rows,
  type = 'text',
  placeholder,
  className,
}: {
  id: string;
  label: string;
  registration: UseFormRegisterReturn;
  error?: string;
  hint?: string;
  required?: boolean;
  rows?: number;
  type?: 'text' | 'date';
  placeholder?: string;
  className?: string;
}) {
  const props = {
    id,
    className: CONTROL_CLASS,
    placeholder,
    'aria-invalid': Boolean(error),
    'aria-describedby': describedBy(id, hint, error),
    ...registration,
  };
  return (
    <Field
      id={id}
      label={label}
      hint={hint}
      error={error}
      required={required}
      className={className}
    >
      {rows ? <textarea rows={rows} {...props} /> : <input type={type} {...props} />}
    </Field>
  );
}

export function SelectField({
  id,
  label,
  registration,
  options,
  error,
  required,
}: {
  id: string;
  label: string;
  registration: UseFormRegisterReturn;
  options: { value: string; label: string }[];
  error?: string;
  required?: boolean;
}) {
  return (
    <Field id={id} label={label} error={error} required={required}>
      <select
        id={id}
        className={`${CONTROL_CLASS} cursor-pointer`}
        aria-invalid={Boolean(error)}
        aria-describedby={describedBy(id, undefined, error)}
        {...registration}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function AddButton({
  label,
  onClick,
  count,
  max,
}: {
  label: string;
  onClick: () => void;
  count: number;
  max: number;
}) {
  const full = count >= max;
  return (
    <button
      type="button"
      className={`${SMALL_BUTTON_CLASS} self-start`}
      onClick={onClick}
      disabled={full}
      title={full ? `Up to ${String(max)} entries` : undefined}
    >
      <PlusIcon className="size-3.5" />
      {label}
    </button>
  );
}

export function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className={REMOVE_BUTTON_CLASS} aria-label={label} onClick={onClick}>
      <CloseIcon className="size-4" />
    </button>
  );
}

export function Row({
  title,
  onRemove,
  children,
}: {
  title: string;
  onRemove: () => void;
  children: ReactNode;
}) {
  return (
    <li className="grid gap-3 rounded-xl border border-line bg-paper/50 p-4">
      <div className="flex items-center justify-between gap-3">
        <strong className="text-[11px] font-bold tracking-wide text-muted uppercase">
          {title}
        </strong>
        <RemoveButton label={`Remove ${title.toLowerCase()}`} onClick={onRemove} />
      </div>
      {children}
    </li>
  );
}

export function SourceFields({
  id,
  name,
  url,
  errors,
}: {
  id: string;
  name: UseFormRegisterReturn;
  url: UseFormRegisterReturn;
  errors: { name?: string; url?: string };
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <TextField
        id={`${id}-source-name`}
        label="Source name"
        registration={name}
        error={errors.name}
        placeholder="e.g. The Commercial Appeal"
      />
      <TextField
        id={`${id}-source-url`}
        label="Source link"
        registration={url}
        error={errors.url}
        placeholder="https://"
      />
    </div>
  );
}

export function Empty({ children }: { children: string }) {
  return <p className="text-xs text-muted">{children}</p>;
}

type BulletListName = 'oppositionTriggers' | 'persuasionLevers';

export function BulletEditor({
  name,
  label,
  itemLabel,
  control,
  register,
  errors,
}: {
  name: BulletListName;
  label: string;
  itemLabel: string;
  control: Control<DossierFormValues>;
  register: UseFormRegister<DossierFormValues>;
  errors: Errors;
}) {
  const { fields, append, remove } = useFieldArray({ control, name });
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-1.5 text-[13px] font-semibold text-navy">{label}</legend>
      {fields.length === 0 && <Empty>None recorded.</Empty>}
      <ul className="grid gap-3">
        {fields.map((field, index) => {
          const id = `${name}-${String(index)}`;
          const error = errors[name]?.[index]?.text?.message;
          return (
            <li key={field.id} className="grid gap-1.5">
              <div className="flex items-start gap-2">
                <label htmlFor={id} className="sr-only">
                  {`${itemLabel} ${String(index + 1)}`}
                </label>
                <input
                  id={id}
                  className={CONTROL_CLASS}
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? `${id}-error` : undefined}
                  {...register(`${name}.${index}.text`)}
                />
                <RemoveButton
                  label={`Remove ${itemLabel.toLowerCase()} ${String(index + 1)}`}
                  onClick={() => remove(index)}
                />
              </div>
              {error && <FieldError id={`${id}-error`} message={error} />}
              <Checkbox
                label="Inferred, not stated in a source"
                className="text-xs"
                {...register(`${name}.${index}.inferred`)}
              />
            </li>
          );
        })}
      </ul>
      <AddButton
        label={`Add ${itemLabel.toLowerCase()}`}
        onClick={() => append({ text: '', inferred: false })}
        count={fields.length}
        max={DOSSIER_LIMITS.list}
      />
    </fieldset>
  );
}
