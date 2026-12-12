import {
  catchError, defer, filter, firstValueFrom, Observable, of, repeat, take, takeUntil, timeout
} from 'rxjs';
import type { TestResultsOverviewResponse } from '../../../shared/services/test-result/test-result.service';

export function emptyOverview(): TestResultsOverviewResponse {
  return {
    testPersons: 0,
    testGroups: 0,
    uniqueBooklets: 0,
    uniqueUnits: 0,
    uniqueResponses: 0,
    responseStatusCounts: {},
    sessionBrowserCounts: {},
    sessionOsCounts: {},
    sessionScreenCounts: {}
  };
}

// A successfully loaded overview is final even if all counters are unchanged.
export function loadImportOverview(
  load: () => Observable<TestResultsOverviewResponse | null>,
  cancellation: Observable<void>,
  phase: 'before' | 'after'
): Promise<TestResultsOverviewResponse | null> {
  const request = defer(load).pipe(
    timeout(5000),
    take(1),
    catchError(() => of(null)),
    filter(overview => overview !== null)
  );
  const attempts = phase === 'before' ? request : request.pipe(
    repeat({ count: 4, delay: 1000 }),
    timeout({ first: 20000, with: () => of(null) })
  );
  return firstValueFrom(attempts.pipe(takeUntil(cancellation)), { defaultValue: null });
}
