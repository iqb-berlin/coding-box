import { generateReplayUrl } from './replay-url.util';

it('preserves legacy links and carries a distinct coding variable through the query', () => {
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
  expect(generateReplayUrl({ ...params, variableId: 'old' })).toBe(legacy);
  expect(generateReplayUrl({ ...params, variableId: 'total&1' })).toBe(`${legacy}&variableId=total%261`);
});
