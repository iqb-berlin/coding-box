import {
  NEVER, of, Subject, throwError
} from 'rxjs';
import { emptyOverview, loadImportOverview } from './testcenter-overview';

describe('testcenter overview', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('accepts unchanged totals and retries only unavailable results', async () => {
    const overview = emptyOverview();
    const load = jest.fn().mockReturnValueOnce(throwError(() => new Error('offline')))
      .mockReturnValueOnce(of(null)).mockReturnValue(of(overview));
    const result = loadImportOverview(load, NEVER, 'after');
    await jest.advanceTimersByTimeAsync(2000);
    expect(await result).toBe(overview);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it.each([['before', 5000, 1], ['after', 20000, 4]] as const)(
    'limits the %s request window', async (phase, duration, count) => {
      const load = jest.fn(() => NEVER);
      const result = loadImportOverview(load, NEVER, phase);
      await jest.advanceTimersByTimeAsync(duration);
      expect(await result).toBeNull();
      expect(load).toHaveBeenCalledTimes(count);
    }
  );

  it('cancels the delay between retries on workspace change', async () => {
    const cancellation = new Subject<void>();
    const load = jest.fn(() => of(null));
    const result = loadImportOverview(load, cancellation, 'after');
    cancellation.next();
    expect(await result).toBeNull();
    await jest.advanceTimersByTimeAsync(20000);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
