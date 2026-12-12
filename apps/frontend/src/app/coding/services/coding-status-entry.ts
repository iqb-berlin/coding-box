import {
  Observable, finalize, map, of, shareReplay, tap
} from 'rxjs';

/** One request slot per status. A replaced request can finish for its existing subscribers only. */
export class StatusEntry<T> {
  value?: T;
  private pending?: Observable<T>;
  private lookup?: Observable<T | null>;

  load(fetch: () => Observable<T>, force = false): Observable<T> {
    if (!force && this.value !== undefined) return of(this.value);
    if (!force && this.pending) return this.pending;

    const request = fetch().pipe(
      tap(value => {
        if (this.pending === request) this.value = value;
      }),
      finalize(() => {
        if (this.pending === request) this.pending = undefined;
      }),
      shareReplay({ bufferSize: 1, refCount: true })
    );
    this.pending = request;
    return request;
  }

  // Cache-only requests may miss. They never block a full refresh or replace a newer result.
  cacheOnly(fetch: () => Observable<T | null>, active: () => boolean): Observable<T | null> {
    if (this.value !== undefined) return of(this.value);
    if (this.lookup) return this.lookup;

    const request = fetch().pipe(
      map(value => (active() ? this.value ?? value : null)),
      tap(value => {
        if (this.lookup === request && value !== null) this.value = value;
      }),
      finalize(() => {
        if (this.lookup === request) this.lookup = undefined;
      }),
      shareReplay({ bufferSize: 1, refCount: true })
    );
    this.lookup = request;
    return request;
  }
}
