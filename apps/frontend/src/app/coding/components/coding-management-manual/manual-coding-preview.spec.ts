import { TextDecoder, TextEncoder } from 'node:util';
import { ReadableStream } from 'node:stream/web';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateService } from '@ngx-translate/core';
import { BehaviorSubject, of } from 'rxjs';
import { AppService } from '../../../core/services/app.service';
import { AuthService } from '../../../core/services/auth.service';
import { SERVER_URL } from '../../../injection-tokens';
import { WorkspaceSettingsService } from '../../../shared/services/workspace/workspace-settings.service';
import { CodingBackgroundJobsService } from '../../services/coding-background-jobs.service';
import { TestPersonCodingService } from '../../services/test-person-coding.service';
import * as interpretation from './coding-import-file';
import { ManualCodingImportFacade } from './manual-coding-import.facade';

describe('manual coding preview stream', () => {
  const original = { fetch: globalThis.fetch, TextDecoder: globalThis.TextDecoder };

  afterEach(() => {
    jest.restoreAllMocks();
    Object.assign(globalThis, original);
  });

  it.each([
    { end: 'result', expected: 'idle', dialogs: 2 },
    { end: 'no-body', expected: 'error', dialogs: 1 },
    { end: 'invalid-result', expected: 'error', dialogs: 1 },
    { end: 'trailing-result', expected: 'idle', dialogs: 2 },
    { end: 'malformed', expected: 'error', dialogs: 1 },
    { end: 'error', expected: 'error', dialogs: 1 },
    { end: 'eof', expected: 'error', dialogs: 1 }
  ])('settles the preview on $end', async ({ end, expected, dialogs }) => {
    const selection = {
      sourceFormat: 'external-coding', scoreMode: 'import', existingCodingMode: 'fill-empty'
    };
    const dialog = {
      open: jest.fn().mockReturnValue({ afterClosed: () => of(selection), close: jest.fn() })
    };
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(), TestPersonCodingService, ManualCodingImportFacade,
        { provide: SERVER_URL, useValue: '/api/' },
        { provide: AuthService, useValue: { getValidSession: async () => undefined } },
        { provide: WorkspaceSettingsService, useValue: {} },
        { provide: CodingBackgroundJobsService, useValue: {} },
        { provide: AppService, useValue: { selectedWorkspaceId: 5, selectedWorkspaceId$: new BehaviorSubject(5) } },
        { provide: MatDialog, useValue: dialog },
        { provide: MatSnackBar, useValue: { open: jest.fn() } },
        { provide: TranslateService, useValue: { instant: (key: string) => key } }
      ]
    });
    const facade = TestBed.inject(ManualCodingImportFacade);
    jest.spyOn(interpretation, 'detectCodingImportFormat').mockResolvedValue({
      fileName: 'codes.csv',
      detectedFormat: 'external-coding',
      title: '',
      description: '',
      canImport: true,
      headers: [],
      helpItems: []
    });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (message: object): void => {
          const event = `data: ${JSON.stringify(message)}\n\n`;
          const bytes = new TextEncoder().encode(event);
          for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        };
        send({ progress: 42, message: 'Prüfung' });
        if (end === 'malformed') controller.enqueue(new TextEncoder().encode('data: {broken'));
        if (end === 'invalid-result') send({ result: {} });
        if (end === 'trailing-result') {
          const result = {
            message: 'Prüfung', processedRows: 0, updatedRows: 0, errors: [], affectedRows: []
          };
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ result })}`));
        }
        if (end === 'result') {
          send({
            progress: 100,
            result: {
              message: 'ok', processedRows: 1, updatedRows: 1, errors: [], affectedRows: []
            }
          });
        }
        if (end === 'error') send({ progress: 0, error: true, message: 'Error' });
        controller.close();
      }
    });
    const request = jest.fn().mockResolvedValue({ ok: true, body: end === 'no-body' ? null : body });
    Object.assign(globalThis, { TextDecoder, fetch: request });

    await facade.importFile(new File(['unit_key,variable_id,code\nU,V,1'], 'codes.csv'));

    expect(request).toHaveBeenCalledTimes(1);
    expect(facade.isImporting()).toBe(false);
    expect(dialog.open).toHaveBeenCalledTimes(dialogs);
    expect(facade.progress()).toMatchObject({ status: expected });
    if (expected === 'error' && end !== 'error') {
      expect(facade.progress()).toMatchObject({ error: 'ui-text.manual-coding-import.incomplete' });
    }
  });
});
