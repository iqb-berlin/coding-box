import { createExclusionMatcher, isExcludedByResolvedExclusions } from './workspace-exclusion-query.util';

describe('Workspace exclusion matching', () => {
  const exclusions = {
    globalIgnoredUnits: [' global.XML ', ''],
    ignoredBooklets: [' hidden ', ''],
    testletIgnoredUnits: [{ bookletId: ' local ', unitId: 'unit.XML' }, { bookletId: 'local', unitId: 'Other' }]
  };
  const indexed = createExclusionMatcher(exclusions);

  it.each([
    ['Hidden', null, true],
    [null, 'Global', true],
    [' book ', ' Global.xmL ', true],
    ['LOCAL', ' unit ', true],
    [' local ', 'OTHER.xml', true],
    ['other', 'unit', false],
    ['local', 'unit2', false],
    [null, null, false],
    [' ', ' ', false]
  ] as const)('uses the same decision for booklet %s and unit %s in single and bulk queries', (booklet, unit, expected) => {
    expect(indexed(booklet, unit)).toBe(expected);
    expect(isExcludedByResolvedExclusions(exclusions, booklet, unit)).toBe(expected);
  });
});
