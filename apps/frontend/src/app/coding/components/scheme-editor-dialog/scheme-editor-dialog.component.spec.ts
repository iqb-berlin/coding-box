import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  MAT_DIALOG_DATA, MatDialog, MatDialogRef
} from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { of, Subject } from 'rxjs';
import {
  Component, EventEmitter, input, output
} from '@angular/core';
import { VariableInfo } from '@iqbspecs/variable-info/variable-info.interface';
import { SchemerConfig } from '../schemer/schemer-config.interface';
import { UnitScheme } from '../schemer/unit-scheme.interface';
import { SchemeEditorDialogComponent, SchemeEditorDialogData } from './scheme-editor-dialog.component';
import { FileService } from '../../../shared/services/file/file.service';

import { ConfirmDialogComponent } from '../../../shared/dialogs/confirm-dialog.component';
import { StandaloneUnitSchemerComponent } from '../schemer/unit-schemer.component';

@Component({
  selector: 'coding-box-unit-schemer',
  template: '',
  standalone: true
})
class MockStandaloneUnitSchemerComponent {
  readonly schemerHtml = input('');
  readonly unitScheme = input<UnitScheme>();
  readonly schemerConfig = input<SchemerConfig>();
  readonly schemeChanged = output<UnitScheme>();
  readonly schemerError = output<string>();
}

describe('SchemeEditorDialogComponent', () => {
  let component: SchemeEditorDialogComponent;
  let fixture: ComponentFixture<SchemeEditorDialogComponent>;
  let mockFileService: Partial<FileService>;

  let mockDialogRef: Partial<MatDialogRef<SchemeEditorDialogComponent>>;
  let mockSnackBar: Partial<MatSnackBar>;
  let mockDialog: Partial<MatDialog>;
  let mockTranslateService: Partial<TranslateService>;
  let mockRouter: Partial<Router>;
  let snackBarAction$: Subject<void>;

  const mockData: SchemeEditorDialogData = {
    workspaceId: 1,
    fileId: 'file-1',
    fileName: 'test-scheme.vocs',
    content: '{"version":"3.4","variableCodings":[]}'
  };

  beforeEach(async () => {
    mockFileService = {
      getUnitInfo: jest.fn().mockReturnValue(of({})),
      getFilesList: jest.fn().mockReturnValue(of({ data: [{ id: 's1', filename: 'schemer.html', created_at: new Date() }] })),
      downloadFile: jest.fn().mockReturnValue(of({ base64Data: btoa('<html lang="en"></html>') })),
      deleteFiles: jest.fn().mockReturnValue(of(true)),
      uploadTestFiles: jest.fn().mockReturnValue(of({ failed: 0, conflicts: [] })),
      getVariableInfoForScheme: jest.fn().mockReturnValue(of([]))
    };

    mockDialogRef = {
      close: jest.fn()
    };

    snackBarAction$ = new Subject<void>();
    mockSnackBar = {
      open: jest.fn().mockReturnValue({
        onAction: () => snackBarAction$.asObservable(),
        afterDismissed: () => new Subject<void>().asObservable()
      })
    };

    mockDialog = {
      open: jest.fn()
    };
    mockRouter = {
      navigate: jest.fn()
    };
    mockTranslateService = {
      instant: jest.fn().mockImplementation((key: string) => key),
      stream: jest.fn().mockReturnValue(of('')),
      get: jest.fn().mockImplementation((key: string) => of(key)),
      onLangChange: new EventEmitter(),
      onTranslationChange: new EventEmitter(),
      onDefaultLangChange: new EventEmitter()
    };

    await TestBed.configureTestingModule({
      imports: [
        SchemeEditorDialogComponent
      ],
      providers: [
        { provide: FileService, useValue: mockFileService },

        { provide: MatDialogRef, useValue: mockDialogRef },
        { provide: MAT_DIALOG_DATA, useValue: mockData },
        { provide: MatSnackBar, useValue: mockSnackBar },
        { provide: TranslateService, useValue: mockTranslateService },
        { provide: MatDialog, useValue: mockDialog },
        { provide: Router, useValue: mockRouter }
      ]
    })
      .overrideComponent(SchemeEditorDialogComponent, {
        remove: { imports: [StandaloneUnitSchemerComponent] },
        add: { imports: [MockStandaloneUnitSchemerComponent] }
      })
      .compileComponents();

    fixture = TestBed.createComponent(SchemeEditorDialogComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should load schemer HTML and variable info on init', () => {
    expect(mockFileService.getVariableInfoForScheme).toHaveBeenCalledWith(1, 'test-scheme.vocs');
    expect(mockFileService.getFilesList).toHaveBeenCalledWith(1, 1, 10000, 'Schemer');
    expect(mockFileService.downloadFile).toHaveBeenCalledWith(1, 's1');
    expect(component.schemerHtml()).toBe('<html lang="en"></html>');
    expect(component.isLoading()).toBe(false);
  });

  it('should handle scheme changes', () => {
    const newScheme = { scheme: '{"new": true}', schemeType: 'type1' };
    component.onSchemeChanged(newScheme);
    expect(component.unitScheme()).toEqual(newScheme);
    expect(component.hasChanges()).toBe(true);
  });

  it('should show confirm dialog on close if there are changes', () => {
    component.hasChanges.set(true);
    const mockConfirmRef = { afterClosed: () => of(true) };
    (mockDialog.open as jest.Mock).mockReturnValue(mockConfirmRef);

    component.close();

    expect(mockDialog.open).toHaveBeenCalledWith(ConfirmDialogComponent, expect.any(Object));
    expect(mockDialogRef.close).toHaveBeenCalledWith(false);
  });

  it('should close immediately if no changes', () => {
    component.hasChanges.set(false);
    component.close();
    expect(mockDialogRef.close).toHaveBeenCalledWith(false);
  });

  it('uploads a mapping-only change alongside the unchanged scheme, including an empty list', () => {
    component.onSchemeChanged({ scheme: mockData.content, schemeType: 'iqb@3.4', derivedVariables: [] });
    expect(component.hasChanges()).toBe(true);
    component.save();
    const form = (mockFileService.uploadTestFiles as jest.Mock).mock.calls[0][1] as FormData;
    expect(form.get('derivedVariables')).toBe('[]');
    expect(form.get('files')).toBeInstanceOf(File);
  });

  it('should save scheme successfully', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    try {
      component.hasChanges.set(true);
      component.unitScheme.set({ scheme: '{"version":"3.4","variableCodings":[]}', schemeType: 'iqb@3.4' });

      // Mock getFilesList for Resource to find existing file
      (mockFileService.getFilesList as jest.Mock).mockReturnValueOnce(of({ data: [{ id: 'r1', filename: 'test-scheme.vocs', file_type: 'Resource' }] }));

      component.save();
      await jest.advanceTimersByTimeAsync(0);

      expect(mockFileService.deleteFiles).not.toHaveBeenCalled();
      expect(mockFileService.uploadTestFiles).toHaveBeenCalledWith(
        1,
        expect.any(FormData),
        true,
        ['test-scheme.vocs']
      );
      expect(mockSnackBar.open).toHaveBeenCalledWith(
        'coding.schemer.save-success',
        'coding.schemer.check-coding-status',
        { duration: 10000 }
      );
      expect(mockDialogRef.close).toHaveBeenCalledWith(true);

      snackBarAction$.next();
      await jest.advanceTimersByTimeAsync(0);

      expect(mockRouter.navigate).toHaveBeenCalledWith(
        ['/workspace-admin/1/coding/management'],
        { queryParams: { refreshCodingFreshness: '1' } }
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('should show a freshness warning with navigation action after saving', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    try {
      component.hasChanges.set(true);
      component.unitScheme.set({ scheme: '{"version":"3.4","variableCodings":[]}', schemeType: 'iqb@3.4' });

      (mockFileService.getFilesList as jest.Mock).mockReturnValueOnce(of({
        data: [{ id: 'r1', filename: 'test-scheme.vocs', file_type: 'Resource' }]
      }));
      (mockFileService.uploadTestFiles as jest.Mock).mockReturnValueOnce(of({
        failed: 0,
        conflicts: [],
        issues: [{
          level: 'warning',
          category: 'coding_freshness',
          message: 'Datei wurde gespeichert'
        }]
      }));

      component.save();
      await jest.advanceTimersByTimeAsync(0);

      expect(mockSnackBar.open).toHaveBeenCalledWith(
        'coding.schemer.save-freshness-warning',
        'coding.schemer.check-coding-status',
        { duration: 10000 }
      );

      snackBarAction$.next();
      await jest.advanceTimersByTimeAsync(0);

      expect(mockRouter.navigate).toHaveBeenCalledWith(
        ['/workspace-admin/1/coding/management'],
        { queryParams: { refreshCodingFreshness: '1' } }
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('should handle save error', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    try {
      component.hasChanges.set(true);
      component.unitScheme.set({ scheme: '{"version":"3.4","variableCodings":[]}', schemeType: 'iqb@3.4' });
      (mockFileService.uploadTestFiles as jest.Mock).mockReturnValue(of({ failed: 1, conflicts: [] }));

      // Mock getFilesList for Resource to NOT find existing file
      (mockFileService.getFilesList as jest.Mock).mockReturnValueOnce(of({ data: [] }));

      component.save();
      await jest.advanceTimersByTimeAsync(0);

      expect(mockSnackBar.open).toHaveBeenCalledWith('coding.schemer.save-error', 'Error', expect.any(Object));
    } finally {
      jest.useRealTimers();
    }
  });

  it('should handle save when file does not exist initially', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    try {
      component.hasChanges.set(true);
      component.unitScheme.set({ scheme: '{"version":"3.4","variableCodings":[]}', schemeType: 'iqb@3.4' });

      // Mock getFilesList for Resource to NOT find existing file
      (mockFileService.getFilesList as jest.Mock).mockReturnValueOnce(of({ data: [] }));

      component.save();
      await jest.advanceTimersByTimeAsync(0);

      expect(mockFileService.deleteFiles).not.toHaveBeenCalled();
      expect(mockFileService.uploadTestFiles).toHaveBeenCalled();
      expect(mockSnackBar.open).toHaveBeenCalledWith(
        'coding.schemer.save-success',
        'coding.schemer.check-coding-status',
        { duration: 10000 }
      );
      expect(mockDialogRef.close).toHaveBeenCalledWith(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('should show error via snackbar on schemer error', () => {
    const errorMsg = 'Something went wrong';
    component.onError(errorMsg);
    expect(mockSnackBar.open).toHaveBeenCalledWith('coding.schemer.schemer-error', 'Error', expect.any(Object));
  });

  it('should pretty print JSON scheme', () => {
    component.unitScheme.set({ scheme: '{"a":1}', schemeType: 'test' });
    expect(component.prettyScheme()).toContain('{\n  "a": 1\n}');
  });

  it('should return raw string if pretty print fails', () => {
    component.unitScheme.set({ scheme: 'invalid-json', schemeType: 'test' });
    expect(component.prettyScheme()).toBe('invalid-json');
  });

  it('should merge variables when scheme changes if new scheme has none', () => {
    const originalVariables: VariableInfo[] = [{
      id: 'v1',
      type: 'string',
      format: '',
      multiple: false,
      nullable: true,
      values: [],
      valuePositionLabels: []
    }];
    component.unitScheme.set({ scheme: '{}', schemeType: 'test', variables: originalVariables });

    // New scheme without variables
    const newScheme: UnitScheme = { scheme: '{"updated":true}', schemeType: 'test' };

    component.onSchemeChanged(newScheme);

    expect(component.unitScheme().variables).toBe(originalVariables);
    expect(component.hasChanges()).toBe(true);
  });
});
