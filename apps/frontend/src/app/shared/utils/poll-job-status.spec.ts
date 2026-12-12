import {
  NEVER, of, delay, finalize, take
} from 'rxjs';
import { pollJobProgress, pollJobStatus } from './poll-job-status';

describe('pollJobStatus', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('skips ticks during a slow request and continues after it finishes', () => {
    const read = jest.fn(() => of('done').pipe(delay(2500)));
    const next = jest.fn();
    pollJobStatus(read).pipe(take(2)).subscribe(next);
    jest.advanceTimersByTime(7000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(next).toHaveBeenCalledTimes(2);
  });

  it('starts auxiliary progress synchronously and resumes after a stalled response', () => {
    const read = jest.fn().mockReturnValueOnce(NEVER).mockReturnValue(of(42));
    const next = jest.fn();
    pollJobProgress(read, 700).pipe(take(2)).subscribe(next);
    expect(read).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(31000);
    expect(next.mock.calls).toEqual([[null], [42]]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('releases the in-flight request when its owner unsubscribes', () => {
    const released = jest.fn();
    const sub = pollJobStatus(() => NEVER.pipe(finalize(released))).subscribe();
    jest.advanceTimersByTime(500);
    sub.unsubscribe();
    expect(released).toHaveBeenCalledTimes(1);
  });

  it('reports an unresponsive request through the caller error path', () => {
    const error = jest.fn();
    pollJobStatus(() => NEVER).subscribe({ error });
    jest.advanceTimersByTime(30000);
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ name: 'TimeoutError' }));
  });
});
