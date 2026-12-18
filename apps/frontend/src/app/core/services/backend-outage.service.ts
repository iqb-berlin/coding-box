import {
  DestroyRef, Injectable, inject, signal
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpBackend, HttpClient, HttpErrorResponse } from '@angular/common/http';
import {
  EMPTY, Subject, catchError, exhaustMap, filter, finalize, merge, take, timer
} from 'rxjs';
import { SERVER_URL } from '../../injection-tokens';
import { AppHttpError } from '../interceptors/app-http-error.class';

const CHECK_INTERVAL_MS = 10_000;
const reportedFailures = new WeakSet<HttpErrorResponse>();

// Local handlers still receive the original error to preserve drafts and failed-save state.
export function wasReportedAsBackendOutage(error: unknown): boolean {
  return error instanceof HttpErrorResponse && reportedFailures.has(error);
}

@Injectable({ providedIn: 'root' })
export class BackendOutageService {
  private readonly destroyRef = inject(DestroyRef);
  // Readiness is public. A failed check must never trigger token renewal or another warning.
  private readonly http = new HttpClient(inject(HttpBackend));
  private readonly readinessUrl = `${inject(SERVER_URL)}health/ready`;
  private readonly retries = new Subject<void>();
  private readonly currentFailure = signal<AppHttpError | null>(null);
  readonly failure = this.currentFailure.asReadonly();
  readonly checking = signal(false);

  report(error: HttpErrorResponse, details: AppHttpError): void {
    reportedFailures.add(error);
    if (this.currentFailure()) return;

    this.currentFailure.set(details);
    merge(timer(CHECK_INTERVAL_MS, CHECK_INTERVAL_MS), this.retries).pipe(
      exhaustMap(() => {
        this.checking.set(true);
        return this.http.get<{ status: string }>(this.readinessUrl, { timeout: 5000 }).pipe(
          catchError(() => EMPTY),
          finalize(() => this.checking.set(false))
        );
      }),
      filter(result => result?.status === 'ok'),
      take(1),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe(() => this.currentFailure.set(null));
  }

  retry(): void {
    this.retries.next();
  }
}
