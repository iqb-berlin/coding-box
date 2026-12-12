import { Booklet } from './test-results.models';
import { hasShortBookletProcessingTime } from './booklet-result-status';

describe('short controller runs in the person view', () => {
  const booklet: Booklet = {
    id: 1, personid: 1, name: 'B', size: 1, units: [], logs: []
  };

  it('requires a measured duration strictly below the selected threshold', () => {
    expect(hasShortBookletProcessingTime(booklet, 60000)).toBe(false);
    expect(hasShortBookletProcessingTime({ ...booklet, shortestRunDurationMs: null }, 60000)).toBe(false);
    const measured = { ...booklet, shortestRunDurationMs: 60000 };
    expect(hasShortBookletProcessingTime(measured, 60000)).toBe(false);
    expect(hasShortBookletProcessingTime(measured, 60001)).toBe(true);
  });
});
