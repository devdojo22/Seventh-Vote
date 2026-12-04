import { BulletList } from '@/components/ui/BulletList';
import { Callout } from '@/components/ui/Callout';
import type { SimulationCheck } from './simulation-api';

export function SimulationChecks({
  checks,
  className = '',
}: {
  checks: readonly SimulationCheck[] | undefined;
  className?: string;
}) {
  if (!checks || checks.length === 0) return null;
  return (
    <Callout title="Check before relying on this" className={className}>
      <BulletList items={checks.map((check) => check.message)} className="mt-1" />
    </Callout>
  );
}
