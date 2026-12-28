import { BackLink } from '@/components/BackLink';
import { PageHeader } from '@/components/PageHeader';

const COPY = {
  'no-access': {
    title: 'Dossiers aren’t available',
    body: 'Choose a workspace you belong to from the workspace menu to see its dossiers.',
  },
  'no-edit': {
    title: 'You can’t edit dossiers',
    body: 'Editing dossiers needs the Principal’s permission. Ask them if your access needs to change.',
  },
} as const;

export function DossierNotAvailable({ reason }: { reason: keyof typeof COPY }) {
  const copy = COPY[reason];
  return (
    <section className="space-y-8">
      <PageHeader eyebrow="Member dossiers" title={copy.title} description={copy.body} />
      {reason === 'no-edit' && <BackLink to="/dossiers" label="All dossiers" />}
    </section>
  );
}
