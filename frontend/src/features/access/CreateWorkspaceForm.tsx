import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { CONTROL_CLASS, ErrorMessage, Field } from '@/components/ui/Field';
import { useAppStore } from '@/stores/app-store';
import { createWorkspace } from './access-api';
import { describeAccessError } from './access-errors';

const createSchema = z.object({
  name: z.string().trim().min(1, 'Enter a workspace name.').max(120, 'Use a shorter name.'),
  slug: z
    .string()
    .trim()
    .min(2, 'Use at least 2 characters.')
    .max(60, 'Use at most 60 characters.')
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, digits and single hyphens.'),
});
type CreateValues = z.infer<typeof createSchema>;

export function CreateWorkspaceForm({ onCreated }: { onCreated: () => void }) {
  const showToast = useAppStore((s) => s.showToast);
  const [error, setError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<CreateValues>({
    resolver: zodResolver(createSchema),
    defaultValues: { name: '', slug: '' },
  });

  const onValid = async (values: CreateValues) => {
    setError(null);
    try {
      await createWorkspace(values.name, values.slug);
      reset();
      showToast('Workspace created');
      onCreated();
    } catch (caught) {
      setError(describeAccessError(caught));
    }
  };

  return (
    <Card>
      <form noValidate className="grid gap-4" onSubmit={(e) => void handleSubmit(onValid)(e)}>
        <div>
          <h2 className="font-display text-lg font-bold text-navy">Create a workspace</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            A new workspace starts with no members. Designate its Principal next.
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="workspace-name" label="Name" error={errors.name?.message}>
            <input
              id="workspace-name"
              className={CONTROL_CLASS}
              autoComplete="off"
              aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? 'workspace-name-error' : undefined}
              {...register('name')}
            />
          </Field>
          <Field id="workspace-slug" label="Short identifier" error={errors.slug?.message}>
            <input
              id="workspace-slug"
              className={CONTROL_CLASS}
              autoComplete="off"
              placeholder="city-council"
              aria-invalid={Boolean(errors.slug)}
              aria-describedby={errors.slug ? 'workspace-slug-error' : undefined}
              {...register('slug')}
            />
          </Field>
        </div>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <Button type="submit" disabled={isSubmitting} aria-busy={isSubmitting}>
            {isSubmitting ? 'Creating…' : 'Create workspace'}
          </Button>
          <ErrorMessage message={error} />
        </div>
      </form>
    </Card>
  );
}
