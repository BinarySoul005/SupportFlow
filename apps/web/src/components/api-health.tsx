'use client';

import { healthStatusSchema } from '@supportflow/contracts';
import { CheckCircle2, CircleAlert, LoaderCircle, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';

type CheckState = { kind: 'loading' } | { kind: 'ok' } | { kind: 'error'; message: string };

export function ApiHealth() {
  const [state, setState] = useState<CheckState>({ kind: 'loading' });

  const check = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      const response = await fetch('/health/live', { cache: 'no-store' });
      if (!response.ok) {
        throw new Error(`Health request failed with status ${String(response.status)}`);
      }
      const parsed = healthStatusSchema.safeParse(await response.json());
      if (!parsed.success) {
        throw new Error('Health response did not match the contract');
      }
      setState({ kind: 'ok' });
    } catch (error: unknown) {
      setState({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Health request failed',
      });
    }
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  return (
    <div className="mt-3 flex flex-col gap-3">
      <div className="min-h-12 text-sm" aria-live="polite">
        {state.kind === 'loading' ? (
          <p className="flex items-center gap-2 text-muted">
            <LoaderCircle className="size-4" aria-hidden="true" />
            Checking API health...
          </p>
        ) : null}
        {state.kind === 'ok' ? (
          <div className="flex flex-col gap-1">
            <p className="flex items-center gap-2 font-medium text-ink">
              <CheckCircle2 className="size-4 text-accent" aria-hidden="true" />
              API is healthy.
            </p>
            <p className="text-muted">Live health check from this page.</p>
          </div>
        ) : null}
        {state.kind === 'error' ? (
          <div className="flex flex-col gap-1" role="alert">
            <p className="flex items-center gap-2 font-medium text-ink">
              <CircleAlert className="size-4 text-accent" aria-hidden="true" />
              API health check failed.
            </p>
            <p className="text-muted">{state.message}</p>
          </div>
        ) : null}
      </div>
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={state.kind === 'loading'}
          onClick={() => {
            void check();
          }}
        >
          <RotateCw className="size-3.5" aria-hidden="true" />
          Check again
        </Button>
      </div>
    </div>
  );
}
