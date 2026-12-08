import { generateReplayUrl } from './replay-url.util';

it('includes every known variable ID, including an ID shared with the anchor', () => {
  const params = {
    serverUrl: 'https://example.org',
    loginName: 'p',
    loginCode: 'c',
    loginGroup: 'g',
    bookletId: 'b',
    unitId: 'u',
    variablePage: '2',
    variableAnchor: 'old',
    workspaceId: 1,
    authToken: ''
  };
  const legacy = generateReplayUrl(params);
  expect(legacy).toBe('https://example.org/#/replay/p@c@g@b/u/2/old?workspaceId=1');
  expect(generateReplayUrl({ ...params, variableId: 'old' })).toBe(`${legacy}&variableId=old`);
  expect(generateReplayUrl({ ...params, variableId: 'total&1' })).toBe(`${legacy}&variableId=total%261`);
});
