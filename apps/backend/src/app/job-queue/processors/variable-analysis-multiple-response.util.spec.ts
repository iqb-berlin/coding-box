import {
  getMultipleResponseCodeMetadata, MultipleResponseCodes, recordMultipleResponseCode
} from './variable-analysis-multiple-response.util';

describe('multiple response schema annotations', () => {
  const rule = { code: 0, score: 0, schemaMatch: 'rule' as const };
  const fallback = { code: 0, score: 0, schemaMatch: 'fallback' as const };

  it.each([[rule, fallback], [fallback, rule]])('keeps the shared code when the origin varies, starting with %o', (first, second) => {
    const codes: MultipleResponseCodes = new Map();
    recordMultipleResponseCode(codes, 'shared', first);
    recordMultipleResponseCode(codes, 'other', first);
    recordMultipleResponseCode(codes, 'shared', second);
    recordMultipleResponseCode(codes, 'shared', first);

    const mixed = getMultipleResponseCodeMetadata(codes.get('shared'));
    expect(mixed).toMatchObject({ code: 0, score: 0, isFromSchema: true });
    expect(mixed.schemaMatch).toBeUndefined();
    expect(getMultipleResponseCodeMetadata(codes.get('other')).schemaMatch).toBe(first.schemaMatch);
  });

  it('preserves explicit choices independently of the whole response code', () => {
    expect(getMultipleResponseCodeMetadata(fallback, 'explicit')).toMatchObject({
      code: 0, score: 0, schemaMatch: 'explicit'
    });
    expect(getMultipleResponseCodeMetadata(null, 'explicit')).toEqual({ schemaMatch: 'explicit' });
  });
});
