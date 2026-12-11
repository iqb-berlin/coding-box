import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
// Importieren
import { MatSnackBar } from '@angular/material/snack-bar';
import { of, Subject } from 'rxjs';
import applicationTranslations from '../../../../assets/i18n/de.json';
import { TestcenterInstancesService } from '../../../core/services/testcenter-instances.service';
import { SysAdminSettingsComponent } from './sys-admin-settings.component';
import { SERVER_URL } from '../../../injection-tokens';
import { SystemSettingsService } from '../../../core/services/system-settings.service';
import { AppService, standardLogo } from '../../../core/services/app.service';
import { LogoService } from '../../../core/services/logo.service';

describe('SysAdminSettingsComponent', () => {
  let component: SysAdminSettingsComponent;
  let fixture: ComponentFixture<SysAdminSettingsComponent>;
  let httpMock: HttpTestingController;
  let snackBar: { open: jest.Mock };
  let systemSettingsService: {
    getContentPoolSettings: jest.Mock;
    updateContentPoolSettings: jest.Mock;
    testContentPoolConnection: jest.Mock;
    getLegalNotice: jest.Mock;
    updateLegalNotice: jest.Mock;
    resetLegalNotice: jest.Mock;
  };

  beforeEach(async () => {
    snackBar = { open: jest.fn() };
    systemSettingsService = {
      getContentPoolSettings: jest.fn(() => of({
        enabled: false,
        baseUrl: '',
        hasApplicationToken: false
      })),
      updateContentPoolSettings: jest.fn(() => of({
        enabled: false,
        baseUrl: '',
        hasApplicationToken: false
      })),
      testContentPoolConnection: jest.fn(() => of({
        success: true,
        acpCount: 2,
        validatedScopes: ['acp.read', 'files.read', 'files.write'],
        message:
          'Verbindung erfolgreich. 2 ACPs erreichbar. Benötigte Scopes geprüft.'
      })),
      getLegalNotice: jest.fn(() => of({
        html: '<p>Legal</p>',
        isDefault: false
      })),
      updateLegalNotice: jest.fn(() => of({
        html: '<p>Updated legal</p>',
        isDefault: false
      })),
      resetLegalNotice: jest.fn(() => of({
        html: '<p>Default legal</p>',
        isDefault: true
      }))
    };

    await TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: TestcenterInstancesService, useValue: { getInstances: () => of([]) } },
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: SERVER_URL,
          useValue: 'http://test-url'
        },
        {
          provide: MatSnackBar,
          useValue: snackBar
        },
        {
          provide: AppService,
          useValue: {
            appLogo: { ...standardLogo }
          }
        },
        {
          provide: LogoService,
          useValue: {
            uploadLogo: jest.fn(),
            deleteLogo: jest.fn(),
            saveLogoSettings: jest.fn()
          }
        },
        {
          provide: SystemSettingsService,
          useValue: systemSettingsService
        } // Hier hinzufügen
      ],
      imports: [TranslateModule.forRoot()]
    }).compileComponents();
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('de', applicationTranslations);
    translate.use('de');
    fixture = TestBed.createComponent(SysAdminSettingsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
    jest.restoreAllMocks();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it.each(['error', 'home.home-page'])('preserves a configured logo description that matches the catalog ID %s', async alt => {
    fixture.destroy();
    TestBed.inject(AppService).appLogo = { ...standardLogo, data: 'custom-logo.png', alt };
    fixture = TestBed.createComponent(SysAdminSettingsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    expect(component.logoAltText()).toBe(alt);
    await fixture.whenStable();

    const input = fixture.nativeElement.querySelector('.logo-alt-text-container input') as HTMLInputElement;
    expect(input.value).toBe(alt);
  });

  it('renders content-pool settings after a delayed response without another UI event', async () => {
    const settings = new Subject<{
      enabled: boolean;
      baseUrl: string;
      hasApplicationToken: boolean;
    }>();
    systemSettingsService.getContentPoolSettings.mockReturnValueOnce(settings.asObservable());
    component.loadContentPoolSettings();
    fixture.detectChanges();

    settings.next({ enabled: true, baseUrl: 'https://content-pool.test', hasApplicationToken: false });
    await fixture.whenStable();

    const urlInput = fixture.nativeElement.querySelector(
      '.content-pool-settings-card input[placeholder*="content-pool.example.org"]'
    ) as HTMLInputElement;
    expect(urlInput.value).toBe('https://content-pool.test');
  });

  describe('legal notice settings', () => {
    it('loads the current legal notice on init', () => {
      expect(systemSettingsService.getLegalNotice).toHaveBeenCalled();
      expect(component.legalNoticeHtml()).toBe('<p>Legal</p>');
      expect(component.isLegalNoticeDefault()).toBe(false);
    });

    it('saves the edited legal notice', () => {
      component.legalNoticeHtml.set(' <p>Edited legal</p> ');

      component.saveLegalNotice();

      expect(systemSettingsService.updateLegalNotice).toHaveBeenCalledWith({
        html: '<p>Edited legal</p>'
      });
      expect(component.legalNoticeHtml()).toBe('<p>Updated legal</p>');
      expect(snackBar.open).toHaveBeenCalledWith(
        'Impressum/Datenschutz-Text wurde gespeichert.',
        'Schließen',
        { duration: 3000 }
      );
    });

    it('requires legal notice text before saving', () => {
      component.legalNoticeHtml.set('   ');

      component.saveLegalNotice();

      expect(systemSettingsService.updateLegalNotice).not.toHaveBeenCalled();
      expect(snackBar.open).toHaveBeenCalledWith(
        'Bitte einen Impressum/Datenschutz-Text hinterlegen.',
        'Schließen',
        { duration: 4000 }
      );
    });

    it('resets legal notice to the built-in default', () => {
      component.resetLegalNoticeToDefault();

      expect(systemSettingsService.resetLegalNotice).toHaveBeenCalled();
      expect(component.legalNoticeHtml()).toBe('<p>Default legal</p>');
      expect(component.isLegalNoticeDefault()).toBe(true);
    });
  });

  describe('testContentPoolConnection', () => {
    it('tests the current URL with an unsaved token and shows the result', () => {
      component.contentPoolSettings.set({
        enabled: true,
        baseUrl: ' http://content-pool.test ',
        hasApplicationToken: false
      });
      component.contentPoolApplicationToken.set(' cp_unsaved_token ');

      component.testContentPoolConnection();

      expect(systemSettingsService.testContentPoolConnection)
        .toHaveBeenCalledWith({
          baseUrl: 'http://content-pool.test',
          applicationToken: 'cp_unsaved_token',
          clearApplicationToken: false
        });
      expect(snackBar.open).toHaveBeenCalledWith(
        'Verbindung erfolgreich. 2 ACPs erreichbar. Benötigte Scopes geprüft.',
        'Schließen',
        { duration: 4000 }
      );
      expect(component.isTestingContentPoolConnection()).toBe(false);
    });

    it('requires a token when no stored token is available', () => {
      component.contentPoolSettings.set({
        enabled: true,
        baseUrl: 'http://content-pool.test',
        hasApplicationToken: false
      });
      component.contentPoolApplicationToken.set('');

      component.testContentPoolConnection();

      expect(systemSettingsService.testContentPoolConnection).not.toHaveBeenCalled();
      expect(snackBar.open).toHaveBeenCalledWith(
        'Bitte ein Content-Pool Application-Token für den Verbindungstest hinterlegen.',
        'Schließen',
        { duration: 4000 }
      );
    });
  });

  describe('exportDatabase', () => {
    beforeEach(() => {
      if (typeof window.URL.createObjectURL === 'undefined') {
        Object.defineProperty(window.URL, 'createObjectURL', { value: jest.fn(), configurable: true });
      }
      if (typeof window.URL.revokeObjectURL === 'undefined') {
        Object.defineProperty(window.URL, 'revokeObjectURL', { value: jest.fn(), configurable: true });
      }

      jest.spyOn(Storage.prototype, 'getItem').mockReturnValue('test-token');
    });

    it('starts an export job, polls status and downloads the SQLite file', async () => {
      jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
      try {
        const anchor = document.createElement('a');
        const clickSpy = jest.spyOn(anchor, 'click').mockImplementation(() => {});
        const createElement = document.createElement.bind(document);
        const createElementSpy = jest.spyOn(document, 'createElement').mockImplementation(
          (tagName, options) => (tagName === 'a' ? anchor : createElement(tagName, options))
        );
        const appendChildSpy = jest.spyOn(document.body, 'appendChild').mockImplementation(node => node);
        const removeChildSpy = jest.spyOn(document.body, 'removeChild').mockImplementation(node => node);

        component.exportDatabase();

        const startRequest = httpMock.expectOne('http://test-url/admin/database/export/sqlite/job');
        expect(startRequest.request.method).toBe('POST');
        startRequest.flush({ jobId: 'job-1', message: 'started' });

        await jest.advanceTimersByTimeAsync(0);

        const statusRequest = httpMock.expectOne('http://test-url/admin/database/export/sqlite/job/job-1');
        expect(statusRequest.request.method).toBe('GET');
        statusRequest.flush({ status: 'completed', progress: 100 });

        const downloadRequest = httpMock.expectOne('http://test-url/admin/database/export/sqlite/job/job-1/download');
        expect(downloadRequest.request.method).toBe('GET');
        downloadRequest.flush(new Blob(['sqlite']));

        expect(clickSpy).toHaveBeenCalled();
        expect(component.isExporting()).toBe(false);
        expect(component.databaseExportStatus()).toBe('completed');

        appendChildSpy.mockRestore();
        removeChildSpy.mockRestore();
        createElementSpy.mockRestore();
      } finally {
        jest.useRealTimers();
      }
    });

    it('re-enables export after a failed job status', async () => {
      jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
      try {
        component.exportDatabase();

        const startRequest = httpMock.expectOne('http://test-url/admin/database/export/sqlite/job');
        startRequest.flush({ jobId: 'job-1', message: 'started' });

        await jest.advanceTimersByTimeAsync(0);

        const statusRequest = httpMock.expectOne('http://test-url/admin/database/export/sqlite/job/job-1');
        statusRequest.flush({ status: 'failed', progress: 42, error: 'Export failed' });

        expect(component.isExporting()).toBe(false);
        expect(component.databaseExportStatus()).toBe('failed');
        expect(component.databaseExportError()).toBe('Export failed');
        expect(snackBar.open).toHaveBeenCalledWith('Export failed', 'Schließen', { duration: 5000 });
      } finally {
        jest.useRealTimers();
      }
    });

    it('renders background export progress after polling without another UI event', async () => {
      jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
      try {
        component.exportDatabase();
        fixture.detectChanges();

        httpMock.expectOne('http://test-url/admin/database/export/sqlite/job')
          .flush({ jobId: 'job-1', message: 'started' });
        await jest.advanceTimersByTimeAsync(0);
        httpMock.expectOne('http://test-url/admin/database/export/sqlite/job/job-1')
          .flush({ status: 'running', progress: 1, phase: 'counting' });
        await jest.advanceTimersByTimeAsync(0);

        const lines = fixture.nativeElement.querySelectorAll('.export-progress .progress-text');
        expect(lines[0].textContent.trim()).toBe('Exportumfang wird ermittelt · 1 %');
        expect(lines[1].textContent.trim()).toBe('Bei großen Datenbanken kann dieser Schritt einige Minuten dauern.');
        component.ngOnDestroy();
      } finally {
        jest.useRealTimers();
      }
    });

    it('starts export without a local token because auth is handled by the interceptor', () => {
      jest.spyOn(Storage.prototype, 'getItem').mockReturnValue(null);

      component.exportDatabase();

      const startRequest = httpMock.expectOne('http://test-url/admin/database/export/sqlite/job');
      expect(startRequest.request.method).toBe('POST');
      expect(startRequest.request.headers.get('Authorization')).toBeNull();
      expect(startRequest.request.headers.get('Accept')).toBe('application/json');
      startRequest.flush(
        { message: 'Unauthorized' },
        { status: 401, statusText: 'Unauthorized' }
      );

      expect(snackBar.open).toHaveBeenCalled();
      expect(component.isExporting()).toBe(false);
    });
  });
});
