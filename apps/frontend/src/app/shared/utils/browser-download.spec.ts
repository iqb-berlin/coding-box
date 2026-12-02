import { canPrepareBrowserDownload } from './browser-download';

describe('browser download tickets', () => {
  const descriptor = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
  afterEach(() => {
    if (descriptor) Object.defineProperty(window, 'isSecureContext', descriptor);
    else Reflect.deleteProperty(window, 'isSecureContext');
  });

  it('uses the cookie ticket only for a secure API on the same origin', () => {
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
    expect(canPrepareBrowserDownload('/api/')).toBe(true);
    expect(canPrepareBrowserDownload('/coding/api/')).toBe(false);
    expect(canPrepareBrowserDownload('https://separate-api.example.test/api/')).toBe(false);
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false });
    expect(canPrepareBrowserDownload('/api/')).toBe(false);
  });
});
