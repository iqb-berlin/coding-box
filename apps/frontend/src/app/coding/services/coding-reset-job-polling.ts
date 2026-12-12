import {
  catchError, defer, filter, finalize, map, Observable, of, repeat, takeWhile
} from 'rxjs';
import { pollJobStatus } from '../../shared/utils/poll-job-status';
import { RESET_VERSION_JOB_STATUS_POLL_ERROR, ResetVersionJobStatus } from './coding-version.service';

export function pollResetJobStatus(
  read: () => Observable<ResetVersionJobStatus>,
  showWarning: () => { dismiss(): void }
): Observable<ResetVersionJobStatus> {
  return defer(() => {
    let failures = 0;
    let warning: ReturnType<typeof showWarning> | undefined;
    return pollJobStatus(read).pipe(
      // A stalled read times out after 30 seconds. Resume polling the same job without releasing its guard.
      catchError(() => of(null)),
      repeat({ delay: 2000 }),
      map(status => {
        if (!status || (status.status === 'failed' && status.error === RESET_VERSION_JOB_STATUS_POLL_ERROR)) {
          failures += 1;
          // Notify immediately on a timeout, or after three consecutive HTTP failures.
          if (!warning && (!status || failures >= 3)) warning = showWarning();
          return null;
        }
        failures = 0;
        warning?.dismiss();
        warning = undefined;
        return status;
      }),
      filter((status): status is ResetVersionJobStatus => !!status),
      takeWhile(status => ['pending', 'processing'].includes(status.status), true),
      finalize(() => warning?.dismiss())
    );
  });
}
