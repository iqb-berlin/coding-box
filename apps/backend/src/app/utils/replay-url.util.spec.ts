import { generateReplayUrl, generateReplayUrlFromRequest } from './replay-url.util';

describe('public replay URLs', () => {
  const params = {
    loginName: 'user',
    loginCode: 'code',
    loginGroup: 'group',
    bookletId: 'book',
    unitId: 'unit',
    variablePage: '0',
    variableAnchor: 'item',
    authToken: '',
    workspaceId: 7
  };

  it('uses the frontend for API responses and background exports, falling back to the request host', () => {
    const original = process.env.FRONTEND_URL;
    const request = { protocol: 'https', get: (name: string) => (name === 'host' ? 'api.example.test' : undefined) };
    try {
      process.env.FRONTEND_URL = 'https://app.example.test/';
      const expected = 'https://app.example.test/#/replay/user@code@group@book/unit/0/item?workspaceId=7';
      expect(generateReplayUrlFromRequest(request, params)).toBe(expected);
      expect(generateReplayUrl({ ...params, serverUrl: 'https://api.example.test' })).toBe(expected);
      delete process.env.FRONTEND_URL;
      expect(generateReplayUrlFromRequest(request, params)).toBe(expected.replace('app.example', 'api.example'));
    } finally {
      if (original === undefined) delete process.env.FRONTEND_URL;
      else process.env.FRONTEND_URL = original;
    }
  });
});
