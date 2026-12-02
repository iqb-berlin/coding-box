describe('production API base URL', () => {
  const runtime = globalThis as typeof globalThis & { RUNTIME_CONFIG?: { backendUrl: string } };
  afterEach(() => { delete runtime.RUNTIME_CONFIG; });
  it.each([
    [undefined, '/api/'],
    ['coding/api/', 'coding/api/'],
    ['https://backend.example.test/custom', 'https://backend.example.test/custom/']
  ])('uses the deployed backend URL %s', (value, expected) => {
    if (value) runtime.RUNTIME_CONFIG = { backendUrl: value };
    jest.isolateModules(() => {
      expect(jest.requireActual('./environment.prod').environment.backendUrl).toBe(expected);
    });
  });
});
