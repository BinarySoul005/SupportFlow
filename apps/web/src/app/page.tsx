import { ApiHealth } from '@/components/api-health';

export default function HomePage() {
  return (
    <div className="min-h-screen bg-canvas text-ink">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex h-12 max-w-5xl items-center px-4 sm:px-6">
          <span className="text-sm font-semibold tracking-wide">SupportFlow</span>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
        <div className="border-b border-line pb-4">
          <h1 className="text-lg font-semibold">System status</h1>
          <p className="mt-1 text-sm text-muted">
            This shell confirms the web app and API share one origin.
          </p>
        </div>
        <section
          aria-labelledby="api-health-heading"
          className="mt-6 max-w-xl rounded-md border border-line bg-surface p-4"
        >
          <h2 id="api-health-heading" className="text-sm font-semibold">
            API health
          </h2>
          <ApiHealth />
        </section>
      </main>
    </div>
  );
}
