import { Callout } from './Callout';

export function LoadError({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry: () => void;
}) {
  return (
    <Callout title={title}>
      <span role="alert">{message}</span>{' '}
      <button type="button" className="cursor-pointer font-semibold underline" onClick={onRetry}>
        Try again
      </button>
    </Callout>
  );
}
