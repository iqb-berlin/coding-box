import {
  defer, exhaustMap, interval, Observable, of, startWith, timeout, timer
} from 'rxjs';

const STATUS_TIMEOUT_MS = 30_000;

/** A timer tick never supersedes a pending response for the same job. */
export function pollJobStatus<T>(
  read: () => Observable<T>,
  intervalMs = 2000,
  initialDelayMs = 0
): Observable<T> {
  return timer(initialDelayMs, intervalMs).pipe(
    exhaustMap(() => defer(read).pipe(timeout({ first: STATUS_TIMEOUT_MS })))
  );
}

/** Auxiliary progress runs alongside the upload. A missing update is recoverable. */
export function pollJobProgress<T>(read: () => Observable<T>, intervalMs: number): Observable<T | null> {
  return interval(intervalMs).pipe(
    startWith(0),
    exhaustMap(() => defer(read).pipe(timeout({ first: STATUS_TIMEOUT_MS, with: () => of(null) })))
  );
}
