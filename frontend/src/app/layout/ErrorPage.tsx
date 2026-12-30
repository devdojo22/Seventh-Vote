import { useDocumentTitle } from '@/lib/route-title';
import { Button } from '@/components/ui/Button';
import { PRIMARY_LINK_CLASS } from '@/components/ui/link-classes';

export function ErrorPage() {
  useDocumentTitle('Something went wrong');
  return (
    <main className="grid min-h-screen place-items-center bg-paper px-4 font-sans text-ink">
      <div role="alert" className="max-w-md space-y-4 text-center">
        <h1 className="font-display text-2xl font-bold tracking-tight text-navy">
          Something went wrong
        </h1>
        <p className="text-sm leading-relaxed text-muted">
          This page stopped working. Reload it to try again. Anything you hadn’t saved may be lost.
        </p>
        <div className="flex flex-col justify-center gap-3 sm:flex-row">
          <Button variant="secondary" onClick={() => window.location.reload()}>
            Reload
          </Button>
          <a href="/" className={PRIMARY_LINK_CLASS}>
            Go to home
          </a>
        </div>
      </div>
    </main>
  );
}
