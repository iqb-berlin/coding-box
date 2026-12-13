import { Component, inject } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateService } from '@ngx-translate/core';
import { BehaviorSubject, of } from 'rxjs';
import { AppService } from '../../../core/services/app.service';
import { TestPersonCodingService } from '../../services/test-person-coding.service';
import { ExternalCodingImportResultDto } from '../../../../../../../api-dto/coding/external-coding-import-result.dto';
import * as interpretation from './coding-import-file';
import { ManualCodingImportFacade } from './manual-coding-import.facade';

@Component({ standalone: true, template: '{{imports.isImporting()}}', providers: [ManualCodingImportFacade] })
class ImportHost { readonly imports = inject(ManualCodingImportFacade); }

const flush = async (): Promise<void> => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };

describe('manual coding import lifecycle', () => {
  let fixture: ComponentFixture<ImportHost>;
  let facade: ManualCodingImportFacade;
  let app: { selectedWorkspaceId: number; selectedWorkspaceId$: BehaviorSubject<number> };
  let api: { importExternalCodingWithProgress: jest.Mock };
  let dialog: { open: jest.Mock };
  let snack: { open: jest.Mock };

  beforeEach(() => {
    app = { selectedWorkspaceId: 5, selectedWorkspaceId$: new BehaviorSubject(5) };
    api = { importExternalCodingWithProgress: jest.fn() };
    dialog = { open: jest.fn().mockReturnValue({ afterClosed: () => of({ sourceFormat: 'external-coding', scoreMode: 'import', existingCodingMode: 'fill-empty' }), close: jest.fn() }) };
    snack = { open: jest.fn() };
    TestBed.configureTestingModule({
      imports: [ImportHost],
      providers: [
        { provide: AppService, useValue: app }, { provide: TestPersonCodingService, useValue: api },
        { provide: MatDialog, useValue: dialog },
        { provide: MatSnackBar, useValue: snack }, { provide: TranslateService, useValue: { instant: (key: string) => key } }
      ]
    });
    fixture = TestBed.createComponent(ImportHost); facade = fixture.componentInstance.imports;
    jest.spyOn(interpretation, 'detectCodingImportFormat').mockResolvedValue({
      fileName: 'codes.csv', detectedFormat: 'external-coding', title: '', description: '', canImport: true, headers: [], helpItems: []
    });
    jest.spyOn(facade as unknown as { fileToBase64: () => Promise<string> }, 'fileToBase64').mockResolvedValue('encoded');
    fixture.detectChanges();
  });
  afterEach(() => { fixture.destroy(); jest.restoreAllMocks(); });

  it.each(['workspace', 'destroy', 'new import'] as const)('aborts the stream and suppresses late progress/results on %s', async target => {
    let finish!: (value: ExternalCodingImportResultDto) => void;
    api.importExternalCodingWithProgress.mockReturnValueOnce(new Promise<ExternalCodingImportResultDto>(resolve => { finish = resolve; }));
    const pending = facade.importFile(new File([''], 'codes.csv'));
    await flush();
    const [, , progress, abortSignal] = api.importExternalCodingWithProgress.mock.calls[0];
    expect(abortSignal.aborted).toBe(false);
    progress(42, 'running');
    expect(facade.progress()).toMatchObject({ status: 'processing', progress: 42 });
    if (target === 'workspace') {
      app.selectedWorkspaceId = 6;
      app.selectedWorkspaceId$.next(6);
      app.selectedWorkspaceId = 5;
      app.selectedWorkspaceId$.next(5);
    } else if (target === 'destroy') {
      fixture.destroy();
    } else {
      dialog.open.mockReturnValueOnce({ afterClosed: () => of(undefined), close: jest.fn() });
      await facade.importFile(new File([''], 'new.csv'));
    }
    expect(abortSignal.aborted).toBe(true);
    progress(99, 'late');
    finish({
      message: 'late', processedRows: 1, updatedRows: 1, errors: [], affectedRows: []
    });
    await pending;
    expect(facade.progress().status).toBe('idle');
    expect(dialog.open).toHaveBeenCalledTimes(target === 'new import' ? 2 : 1);
    expect(snack.open).not.toHaveBeenCalled();
  });

  it('clears a failed preview on retry and uses the original workspace, file and options', async () => {
    api.importExternalCodingWithProgress.mockRejectedValueOnce(new Error('interrupted')).mockResolvedValueOnce({
      message: 'preview', processedRows: 3, updatedRows: 2, errors: [], affectedRows: []
    });
    const file = new File([''], 'codes.csv');
    await facade.importFile(file);
    const [, , progress] = api.importExternalCodingWithProgress.mock.calls[0];
    progress(98, 'late');
    expect(facade.progress()).toMatchObject({ status: 'error', error: 'interrupted' });
    expect(facade.isImporting()).toBe(false);
    await facade.importFile(file);
    expect(dialog.open).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
      data: expect.objectContaining({
        workspaceId: 5,
        fileData: 'encoded',
        fileName: 'codes.csv',
        isPreview: true,
        sourceFormat: 'external-coding',
        scoreMode: 'import',
        existingCodingMode: 'fill-empty',
        processedRows: 3
      })
    }));
    expect(facade.isImporting()).toBe(false);
    expect(facade.progress().status).toBe('idle');
  });

  it('never opens a format dialog after asynchronous file reading outlives the view', async () => {
    let release!: (value: Awaited<ReturnType<typeof interpretation.detectCodingImportFormat>>) => void;
    jest.spyOn(interpretation, 'detectCodingImportFormat').mockReturnValue(new Promise(resolve => { release = resolve; }));
    const pending = facade.importFile(new File([''], 'codes.csv'));
    fixture.destroy();
    release({
      fileName: '', detectedFormat: 'unknown', title: '', description: '', canImport: false, headers: [], helpItems: []
    });
    await pending;
    expect(dialog.open).not.toHaveBeenCalled();
    expect(api.importExternalCodingWithProgress).not.toHaveBeenCalled();
  });
});
