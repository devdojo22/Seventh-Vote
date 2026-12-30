import { Callout } from '@/components/ui/Callout';

export function SettingsConflict({ onReload }: { onReload: () => void }) {
  return (
    <Callout title="Not saved: these settings changed">
      <span role="alert">
        Someone else changed this workspace’s settings after you opened this page. Load the latest
        ones and make your change again; what you typed here will be replaced.
      </span>{' '}
      <button type="button" className="cursor-pointer font-semibold underline" onClick={onReload}>
        Load the latest
      </button>
    </Callout>
  );
}
