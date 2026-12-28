import { Link } from 'react-router';
import { ArrowLeftIcon } from '@/components/ui/icons';

export function BackLink({ to, label }: { to: string; label: string }) {
  return (
    <Link
      to={to}
      className="inline-flex items-center gap-1.5 rounded-lg text-[13px] font-semibold text-muted transition-colors hover:text-navy focus-visible:ring-2 focus-visible:ring-navy focus-visible:outline-none"
    >
      <ArrowLeftIcon className="size-4" />
      {label}
    </Link>
  );
}
