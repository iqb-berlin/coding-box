import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { AuthService } from '../../core/services/auth.service';
import { WorkspaceSettingsService } from '../../shared/services/workspace/workspace-settings.service';
import { SERVER_URL } from '../../injection-tokens';
import { CodingBackgroundJobsService } from './coding-background-jobs.service';
import { TestPersonCodingService } from './test-person-coding.service';

describe('external coding import request cancellation', () => {
  let service: TestPersonCodingService;
  const originalFetch = globalThis.fetch;
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(), TestPersonCodingService, { provide: SERVER_URL, useValue: '/api/' },
        { provide: AuthService, useValue: { getValidSession: jest.fn() } }, { provide: WorkspaceSettingsService, useValue: {} },
        { provide: CodingBackgroundJobsService, useValue: {} }
      ]
    });
    service = TestBed.inject(TestPersonCodingService);
    globalThis.fetch = jest.fn();
  });
  afterEach(() => { globalThis.fetch = originalFetch; });

  it('does not post a file when cancellation happens while checking the session', async () => {
    let release!: (revision: string) => void;
    jest.mocked(TestBed.inject(AuthService).getValidSession)
      .mockReturnValue(new Promise(resolve => { release = resolve; }));
    const controller = new AbortController();
    const work = service.importExternalCodingWithProgress(5, { file: 'data' }, jest.fn(), controller.signal);
    controller.abort(); release('session'); await expect(work).resolves.toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('passes the signal to fetch and treats an aborted request as cancellation', async () => {
    jest.mocked(TestBed.inject(AuthService).getValidSession).mockResolvedValue('session');
    (fetch as jest.Mock).mockImplementation((_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const controller = new AbortController();
    const work = service.importExternalCodingWithProgress(5, { file: 'data' }, jest.fn(), controller.signal);
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledWith('/api/admin/workspace/5/coding/external-coding-import/stream', expect.objectContaining({
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'X-Coding-Box-Browser': '1',
        'X-Coding-Box-Revision': 'session'
      }
    }));
    controller.abort(); await expect(work).resolves.toBeUndefined();
  });
});
