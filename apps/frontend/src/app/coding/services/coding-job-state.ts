import {
  Observable, catchError, defer, exhaustMap, of, startWith, takeWhile, timer
} from 'rxjs';
import type { CodingJobStatus } from '../../models/coding-interfaces';

export type ObservedJobStatus = CodingJobStatus['status'] | 'not-found';
export interface JobStatusError {
  error: string;
  notFound?: boolean;
}

const terminal: Record<ObservedJobStatus, boolean> = {
  pending: false,
  processing: false,
  completed: true,
  failed: true,
  cancelled: true,
  paused: true,
  'not-found': true
};

export function isTerminalJobStatus(status?: ObservedJobStatus | null): boolean {
  return status != null && terminal[status] === true;
}

// The API reports a missing job as an error. Dialogs carry its last observed state.
export function observedJobStatus(response: Pick<CodingJobStatus, 'status'> | JobStatusError): ObservedJobStatus | null {
  if ('status' in response) return response.status;
  return response.notFound ? 'not-found' : null;
}

/** One in-flight request per subscription. Emit the final reply before stopping. */
export function pollCodingJob<T extends Pick<CodingJobStatus, 'status'>>(
  read: () => Observable<T | JobStatusError>, intervalMs: number, firstRead: 'immediate' | 'delayed' = 'delayed'
): Observable<T | JobStatusError> {
  const ticks = timer(intervalMs, intervalMs);
  const requests = firstRead === 'immediate' ? ticks.pipe(startWith(0)) : ticks;
  return requests.pipe(
    exhaustMap(() => defer(read).pipe(
      catchError((error: unknown) => of({ error: error instanceof Error ? error.message : String(error) }))
    )),
    takeWhile(response => !isTerminalJobStatus(observedJobStatus(response)), true)
  );
}
