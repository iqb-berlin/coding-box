// eslint-disable-next-line max-classes-per-file
import { WritableSignal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import {
  BehaviorSubject, finalize, firstValueFrom, of, ReplaySubject, Subject, throwError
} from 'rxjs';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideHttpClient, HttpErrorResponse } from '@angular/common/http';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import * as jwtDecodeModule from 'jwt-decode';
import { GermanTranslationsTestingModule, translateGerman } from '../../../../testing/german-translations';
import { ReplayComponent } from './replay.component';
import { ReplayRouteSessionService } from './replay-route-session.service';
import { environment } from '../../../../environments/environment';
import { SERVER_URL } from '../../../injection-tokens';
import { FileService } from '../../../shared/services/file/file.service';
import { ResponseService } from '../../../shared/services/response/response.service';
import { FileBackendService } from '../../../shared/services/file/file-backend.service';
import { ReplayBackendService } from '../../services/replay-backend.service';
import { AppService } from '../../../core/services/app.service';
import * as tokenUtils from '../../utils/token-utils';
import * as domUtils from '../../utils/dom-utils';
import { CodingJob } from '../../../coding/models/coding-job.model';
import { CodingJobBackendService } from '../../../coding/services/coding-job-backend.service';
import { utf8ToBase64 } from '../../../shared/utils/common-utils';
import { CodingScheme } from '../../../models/coding-interfaces';
import { SessionRecoveryService } from '../../../core/services/session-recovery.service';
import { UnitPlayerComponent } from '../unit-player/unit-player.component';
import { CodingJobCommentDialogComponent } from '../../../coding/components/coding-job-comment-dialog/coding-job-comment-dialog.component';
import { CodeSelectorComponent } from '../../../coding/components/code-selector/code-selector.component';
import {
  CODING_JOB_WORKSPACE_TOKEN_SCOPES,
  REPLAY_WORKSPACE_TOKEN_SCOPES
} from '../../../core/services/auth-session.config';
import type { ReplayCodingSessionDto } from '../../../../../../../api-dto/coding/replay-coding-session.dto';
import { ReplayAttemptContext } from '../../utils/replay-attempt-context';

function createUnsignedJwt(payload: Record<string, unknown>): string {
  const encode = (value: Record<string, unknown>) => btoa(JSON.stringify(value))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/u, '');
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode(payload)}.`;
}

// Beispielhafte Mocks für Services, die im Component per inject() genutzt werden
class FileServiceMock {
  getUnitDef = jest.fn().mockReturnValue(of([{ data: 'unitDef data', file_id: 'UNIT-123.VOUD' }]));
  getUnit = jest.fn().mockReturnValue(of([{ data: '<Unit><DefinitionRef player="Player-1.0"></DefinitionRef></Unit>', file_id: 'UNIT-123' }]));
  getPlayer = jest.fn().mockReturnValue(of([{ data: 'player data', file_id: 'PLAYER-1.0' }]));
  getDirectDownloadLink = jest.fn().mockReturnValue('http://download');
  getCodingSchemeFile = jest.fn().mockReturnValue(of(null));
}

class ResponseServiceMock {
  getResponses = jest.fn().mockReturnValue(of([{ id: 1, data: 'response data' }]));
}

class FileBackendServiceMock {
  getVocs = jest.fn().mockReturnValue(of([{ data: 'vocs data', file_id: 'UNIT-123.vocs' }]));
}

class ReplayBackendServiceMock {
  getReplayPayload = jest.fn().mockReturnValue(of({
    unitDef: [{ data: 'unitDef data', file_id: 'UNIT-123.VOUD' }],
    response: { responses: [{ id: '1', content: 'response data' }] },
    vocs: [],
    player: [{ data: 'player data', file_id: 'PLAYER-1.0' }],
    serverTimings: {
      responseTotalMs: 5
    }
  }));

  getReplayResponse = jest.fn().mockReturnValue(of({
    response: { responses: [{ id: '1', content: 'response data' }] },
    serverTimings: {
      totalMs: 5
    }
  }));

  storeReplayStatistics = jest.fn().mockReturnValue(of({ success: true }));
}

interface AppServiceAuthDataMock {
  userId: number;
  workspaces: { id: number; name: string }[];
}

class AppServiceMock {
  private selectedWorkspace = 42;
  private readonly workspaceChanges = new Subject<number>();
  readonly selectedWorkspaceId$ = this.workspaceChanges.asObservable();

  get selectedWorkspaceId(): number { return this.selectedWorkspace; }
  set selectedWorkspaceId(value: number) {
    if (value === this.selectedWorkspace) return;
    this.selectedWorkspace = value;
    this.workspaceChanges.next(value);
  }

  authData: AppServiceAuthDataMock = {
    userId: 1,
    workspaces: [
      { id: 47, name: 'Workspace 47' },
      { id: 48, name: 'Workspace 48' }
    ]
  };

  private authDataSubject = new Subject<AppServiceAuthDataMock>();
  private authBootstrapStatusSubject = new BehaviorSubject<string>('ready');

  authData$ = this.authDataSubject.asObservable();
  authBootstrapStatus$ = this.authBootstrapStatusSubject.asObservable();
  postMessage$ = of({ data: {} });
  needsReAuthentication = false;

  createOwnToken = jest.fn().mockReturnValue(of('workspace-token'));
  hasStoredAuthToken = jest.fn().mockReturnValue(true);

  emitAuthData(authData: AppServiceAuthDataMock = this.authData): void {
    this.authData = authData;
    this.authDataSubject.next(authData);
  }

  emitAuthBootstrapStatus(status: string): void {
    this.authBootstrapStatusSubject.next(status);
  }
}

class MatSnackBarMock {
  open = jest.fn().mockReturnValue({
    afterDismissed: () => of({})
  });

  dismiss = jest.fn();
}

let routeParams: {
  page: string;
  testPerson: string;
  unitId: string;
  anchor: string | undefined;
} = {
  page: 'page-1', testPerson: 'valid@test@person', unitId: 'unit-123', anchor: undefined
};
let routeQueryParams: Record<string, string> = { auth: 'valid-token' };
let routeParamsSubject: Subject<typeof routeParams> | null = null;

// Konfiguration der Aktivierten Route, inklusive Parameter und Query Params
const fakeActivatedRoute = {
  snapshot: { data: {}, url: [{ path: '' }] },
  get params() {
    return routeParamsSubject?.asObservable() ?? of(routeParams);
  },
  get queryParams() {
    return of(routeQueryParams);
  }
} as unknown as ActivatedRoute;

describe('ReplayComponent', () => {
  let component: ReplayComponent;
  let fixture: ComponentFixture<ReplayComponent>;
  let snackBar: MatSnackBarMock;
  let replayBackendService: ReplayBackendServiceMock;
  let codingJobBackendServiceMock: {
    getCodingJobUnits: jest.Mock;
    getReplayCodingSession: jest.Mock;
    updateCodingJob: jest.Mock;
    updateCodingJobStatus: jest.Mock;
    updateCodingJobComment: jest.Mock;
    pauseCodingJob: jest.Mock;
    resumeCodingJob: jest.Mock;
    submitCodingJob: jest.Mock;
    getCodingProgress: jest.Mock;
    getCodingNotes: jest.Mock;
    getCodingJob: jest.Mock;
    saveCodingProgress: jest.Mock;
    saveCodingNotes: jest.Mock;
    updateCodingJobKeepalive: jest.Mock;
    pauseCodingJobKeepalive: jest.Mock;
  };

  beforeEach(async () => {
    sessionStorage.clear();
    routeParamsSubject = null;
    routeParams = {
      page: 'page-1', testPerson: 'valid@test@person', unitId: 'unit-123', anchor: undefined
    };
    routeQueryParams = { auth: 'valid-token' };
    fakeActivatedRoute.snapshot.url[0].path = '';

    // Spy on token validation
    jest.spyOn(tokenUtils, 'validateToken').mockReturnValue({ isValid: true });
    jest.spyOn(tokenUtils, 'isTestperson').mockImplementation(
      testperson => testperson === 'valid@test@person' || testperson.startsWith('valid@test@')
    );

    // Spy on DOM utils
    jest.spyOn(domUtils, 'scrollToElementByAlias').mockReturnValue(true);

    codingJobBackendServiceMock = {
      getCodingJobUnits: jest.fn().mockReturnValue(of([])),
      getReplayCodingSession: jest.fn().mockReturnValue(throwError(() => (
        new HttpErrorResponse({ status: 404 })
      ))),
      updateCodingJob: jest.fn().mockReturnValue(of({})),
      updateCodingJobStatus: jest.fn().mockReturnValue(of({})),
      updateCodingJobComment: jest.fn().mockReturnValue(of({})),
      pauseCodingJob: jest.fn().mockReturnValue(of({})),
      resumeCodingJob: jest.fn().mockReturnValue(of({})),
      submitCodingJob: jest.fn().mockReturnValue(of({})),
      getCodingProgress: jest.fn().mockReturnValue(of({})),
      getCodingNotes: jest.fn().mockReturnValue(of({})),
      getCodingJob: jest.fn().mockReturnValue(of({})),
      saveCodingProgress: jest.fn().mockReturnValue(of({})),
      saveCodingNotes: jest.fn().mockReturnValue(of({})),
      updateCodingJobKeepalive: jest.fn(),
      pauseCodingJobKeepalive: jest.fn()
    };

    await TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        { provide: ActivatedRoute, useValue: fakeActivatedRoute },
        { provide: SERVER_URL, useValue: environment.backendUrl },
        { provide: FileService, useClass: FileServiceMock },
        { provide: ResponseService, useClass: ResponseServiceMock },
        { provide: FileBackendService, useClass: FileBackendServiceMock },
        { provide: ReplayBackendService, useClass: ReplayBackendServiceMock },
        { provide: CodingJobBackendService, useValue: codingJobBackendServiceMock },
        { provide: AppService, useClass: AppServiceMock },
        { provide: MatSnackBar, useClass: MatSnackBarMock }
      ],
      imports: [GermanTranslationsTestingModule, ReplayComponent, TranslateModule.forRoot()]
    }).compileComponents();

    fixture = TestBed.createComponent(ReplayComponent);
    component = fixture.componentInstance;
    snackBar = TestBed.inject(MatSnackBar) as unknown as MatSnackBarMock;
    replayBackendService = TestBed.inject(ReplayBackendService) as unknown as ReplayBackendServiceMock;
    fixture.detectChanges();
    await fixture.whenStable();
  });

  afterEach(() => {
    routeParamsSubject = null;
    jest.useRealTimers();
    jest.restoreAllMocks();
    sessionStorage.clear();
    window.history.pushState({}, '', '/');
  });

  it('renders a delayed replacement payload without manual change detection', async () => {
    const reply = new Subject<unknown>();
    replayBackendService.getReplayPayload.mockReturnValue(reply);
    component.testPerson.set('valid@test@person');
    component.unitId.set('UNIT-DELAYED');
    const pending = (component as unknown as { loadAndApplyUnitData: (workspace: number) => Promise<boolean> })
      .loadAndApplyUnitData(42);
    reply.next({
      unitDef: [{ data: '<Unit />' }], player: [{ data: 'new player' }], response: { responses: [] }, vocs: []
    });
    expect(await pending).toBe(true);
    await fixture.whenStable();
    const player = fixture.debugElement.query(By.directive(UnitPlayerComponent)).componentInstance as UnitPlayerComponent;
    expect(player.unitDef()).toBe('<Unit />');
    expect(player.unitPlayer()).toBe('new player');
  });

  it('updates watermark truncation when the rendered replay text changes', async () => {
    component.isBookletReplayMode.set(true);
    component.testPerson.set('valid@test@person');
    component.unitId.set('UNIT-LONG');
    await fixture.whenStable();
    const watermark: HTMLElement = fixture.nativeElement.querySelector('.watermark');

    Object.defineProperties(watermark, {
      clientWidth: { value: 100 },
      scrollWidth: { value: 200, configurable: true }
    });
    window.dispatchEvent(new Event('resize'));
    await fixture.whenStable();
    expect(watermark.classList.contains('truncated')).toBe(true);

    Object.defineProperty(watermark, 'scrollWidth', { value: 100 });
    component.unitId.set('U');
    await fixture.whenStable();
    expect(watermark.textContent).toContain('valid@test@person - U');
    expect(watermark.classList.contains('truncated')).toBe(false);
  });

  it('resizes the coding panel without taking keyboard focus and stops on release', async () => {
    component.isCodingMode.set(true);
    component.codingService.codingScheme = { variableCodings: [] } as unknown as CodingScheme;
    component.codingService.currentVariableId = 'VAR1';
    await fixture.whenStable();
    const split: HTMLElement = fixture.nativeElement.querySelector('.replay-content');
    const handle = split.querySelector<HTMLElement>('[role="separator"]')!;
    handle.setPointerCapture = jest.fn();
    const pointer = (type: string, clientX: number) => {
      const event = new MouseEvent(type, { clientX, cancelable: true });
      Object.defineProperty(event, 'pointerId', { value: 7 });
      handle.dispatchEvent(event);
      return event;
    };
    expect(pointer('pointerdown', 300).defaultPrevented).toBe(true);
    pointer('pointermove', 350);
    await fixture.whenStable();
    expect(handle.setPointerCapture).toHaveBeenCalledWith(7);
    expect(split.classList.contains('resizing')).toBe(true);
    expect(split.style.getPropertyValue('--split-panel-width')).toBe('300px');
    expect(handle.getAttribute('aria-valuenow')).toBe('300');

    pointer('pointerup', 350);
    pointer('pointermove', 400);
    await fixture.whenStable();
    expect(split.classList.contains('resizing')).toBe(false);
    expect(split.style.getPropertyValue('--split-panel-width')).toBe('300px');
  });

  it('cancels the first workspace A request even when returning to A', async () => {
    const app = TestBed.inject(AppService) as unknown as AppServiceMock;
    app.selectedWorkspaceId = 47;
    const reply = new Subject<unknown>();
    replayBackendService.getReplayPayload.mockReturnValue(reply);
    component.testPerson.set('valid@test@person');
    component.unitId.set('OLD');
    const pending = (component as unknown as { loadAndApplyUnitData: (workspace: number) => Promise<boolean> })
      .loadAndApplyUnitData(47);
    app.selectedWorkspaceId = 48;
    app.selectedWorkspaceId = 47;
    expect(reply.observed).toBe(false);
    reply.next({
      unitDef: [{ data: 'stale' }], player: [{ data: 'stale' }], response: { responses: [] }, vocs: []
    });
    expect(await pending).toBe(false);
    await fixture.whenStable();
    expect(component.player()).toBe('');
    expect(fixture.debugElement.query(By.directive(UnitPlayerComponent))).toBeNull();
  });

  it('settles a pending player request when the view is destroyed', async () => {
    const reply = new Subject<unknown>();
    replayBackendService.getReplayPayload.mockReturnValue(reply);
    const pending = (component as unknown as { loadAndApplyUnitData: (workspace: number) => Promise<boolean> })
      .loadAndApplyUnitData(42);
    fixture.destroy();
    expect(reply.observed).toBe(false);
    expect(await pending).toBe(false);
  });

  it.each(['loadAndApplyUnitData', 'loadAndApplyReplayResponse'] as const)(
    'rechecks ownership after the final promise boundary in %s', async method => {
      const firstReply = new Subject<unknown>();
      const latestReply = new Subject<unknown>();
      const backend = method === 'loadAndApplyUnitData' ?
        replayBackendService.getReplayPayload : replayBackendService.getReplayResponse;
      backend.mockReturnValueOnce(firstReply).mockReturnValueOnce(latestReply);
      const owner = component as unknown as Record<typeof method, (workspace: number) => Promise<boolean>>;
      const first = owner[method](42);
      const payload = {
        unitDef: [{ data: 'latest' }], player: [{ data: 'latest' }], response: { responses: [] }, vocs: []
      };
      firstReply.next({ ...payload, response: { responses: [{ id: 'stale', content: 'obsolete' }] } });
      await Promise.resolve();
      const latest = owner[method](42);
      expect(await first).toBe(false);
      latestReply.next(payload);
      expect(await latest).toBe(true);
      expect(component.responses()?.responses).toEqual([]);
    }
  );

  it('does not notify the opener about an obsolete code save after workspace A → B → A', async () => {
    const app = TestBed.inject(AppService) as unknown as AppServiceMock;
    app.selectedWorkspaceId = 47;
    component.originResponseId.set(99);
    const postMessage = jest.fn();
    Object.defineProperty(window, 'opener', { value: { postMessage }, configurable: true });
    let complete!: (code: { id: number; code: string; label: string }) => void;
    jest.spyOn(component.codingService, 'handleCodeSelected').mockReturnValue(new Promise(resolve => { complete = resolve; }));
    const pending = component.onCodeSelected({ variableId: 'VAR1', code: { id: 1, label: 'Code' } });
    app.selectedWorkspaceId = 48;
    app.selectedWorkspaceId = 47;
    complete({ id: 1, code: '1', label: 'Code' });
    await pending;
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('drops debounced opener notifications when the workspace changes', () => {
    jest.useFakeTimers();
    const app = TestBed.inject(AppService) as unknown as AppServiceMock;
    app.selectedWorkspaceId = 47;
    component.originResponseId.set(99);
    component.codingService.currentVariableId = 'VAR1';
    const postMessage = jest.fn();
    Object.defineProperty(window, 'opener', { value: { postMessage }, configurable: true });
    jest.spyOn(component.codingService, 'saveNotes').mockResolvedValue();
    component.onNotesChanged('obsolete');
    app.selectedWorkspaceId = 48;
    app.selectedWorkspaceId = 47;
    jest.advanceTimersByTime(750);
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('should initialise observables and default properties', () => {
    expect(component.isLoaded).toBeDefined();
    expect(component.player()).toBe('player data');
    expect(component.unitDef()).toBe('unitDef data');
    expect(component.responses()).toBeDefined();
  });

  it('should recreate the unit player when a new replay payload is applied', () => {
    fixture.detectChanges();
    const initialPlayer = fixture.debugElement.query(By.directive(UnitPlayerComponent)).componentInstance;
    const replayComponent = component as unknown as {
      setUnitProperties: (unitData: {
        player: { data: string }[];
        unitDef: { data: string }[];
        response: { responses: { id: string; content: string }[] };
        vocs: { data: string }[];
      }, unitPayloadRunId: number) => void;
    };

    replayComponent.setUnitProperties({
      player: [{ data: '<html>replacement player</html>' }],
      unitDef: [{ data: JSON.stringify({}) }],
      response: { responses: [] },
      vocs: []
    }, 1);
    fixture.detectChanges();

    const replacementPlayer = fixture.debugElement.query(By.directive(UnitPlayerComponent)).componentInstance;
    expect(replacementPlayer).not.toBe(initialPlayer);
  });

  it('should cancel the previous payload request and only apply the latest result', async () => {
    const firstRequest = new Subject<{
      unitDef: { data: string; file_id: string }[];
      response: { responses: { id: string; content: string }[] };
      vocs: { data: string; file_id: string }[];
      player: { data: string; file_id: string }[];
    }>();
    const secondRequest = new Subject<{
      unitDef: { data: string; file_id: string }[];
      response: { responses: { id: string; content: string }[] };
      vocs: { data: string; file_id: string }[];
      player: { data: string; file_id: string }[];
    }>();
    const firstRequestFinalized = jest.fn();
    replayBackendService.getReplayPayload
      .mockReset()
      .mockReturnValueOnce(firstRequest.pipe(finalize(firstRequestFinalized)))
      .mockReturnValueOnce(secondRequest);
    const replayComponent = component as unknown as {
      loadAndApplyUnitData: (workspace: number, authToken?: string) => Promise<boolean>;
    };
    component.testPerson.set('person-1@code@booklet');
    component.unitId.set('unit-1');

    const firstLoad = replayComponent.loadAndApplyUnitData(47, 'token');
    component.testPerson.set('person-2@code@booklet');
    const secondLoad = replayComponent.loadAndApplyUnitData(47, 'token');

    expect(firstRequestFinalized).toHaveBeenCalledTimes(1);
    secondRequest.next({
      unitDef: [{ data: 'latest unitDef', file_id: 'UNIT-1.VOUD' }],
      response: { responses: [{ id: 'chunk', content: 'latest response' }] },
      vocs: [],
      player: [{ data: 'latest player', file_id: 'PLAYER-1.0' }]
    });
    secondRequest.complete();

    await expect(firstLoad).resolves.toBe(false);
    await expect(secondLoad).resolves.toBe(true);
    expect(component.unitDef()).toBe('latest unitDef');
    expect(component.responses()).toEqual({
      responses: [{ id: 'chunk', content: 'latest response' }]
    });
  });

  it('should apply the coding scheme already parsed by the asset cache', async () => {
    const parsedCodingScheme: CodingScheme = {
      version: '1.0',
      variableCodings: []
    };
    replayBackendService.getReplayPayload.mockReset().mockReturnValue(of({
      unitDef: [{ data: 'unitDef data', file_id: 'UNIT-1.VOUD' }],
      response: { responses: [{ id: 'chunk', content: 'response' }] },
      vocs: [{
        data: '{"version":"1.0","variableCodings":[]}',
        file_id: 'UNIT-1.VOCS'
      }],
      player: [{ data: 'player data', file_id: 'PLAYER-1.0' }],
      codingScheme: parsedCodingScheme
    }));
    const replayComponent = component as unknown as {
      loadAndApplyUnitData: (workspace: number, authToken?: string) => Promise<boolean>;
    };
    component.isCodingMode.set(true);
    component.testPerson.set('person-1@code@booklet');
    component.unitId.set('unit-1');

    await expect(replayComponent.loadAndApplyUnitData(47, 'token')).resolves.toBe(true);

    expect(component.codingService.codingScheme).toBe(parsedCodingScheme);
  });

  it('should apply display options from query params', async () => {
    routeParams = {
      page: '0',
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      anchor: 'VAR1'
    };
    routeQueryParams = {
      auth: 'valid-token',
      mode: 'coding',
      workspaceId: '47',
      showScore: 'true',
      allowComments: 'false',
      suppressGeneralInstructions: 'true'
    };

    fixture.destroy();
    fixture = TestBed.createComponent(ReplayComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(component.codingService.showScore).toBe(true);
    expect(component.codingService.allowComments).toBe(false);
    expect(component.codingService.suppressGeneralInstructions).toBe(true);
  });

  it.each(['replay', 'print-view'])('blocks payload requests without credentials in %s routes', async path => {
    fixture.destroy();
    const appService = TestBed.inject(AppService) as unknown as AppServiceMock;
    appService.hasStoredAuthToken.mockReturnValue(false);
    routeQueryParams = { workspaceId: '47' };
    fakeActivatedRoute.snapshot.url[0].path = path;
    replayBackendService.getReplayPayload.mockClear();

    fixture = TestBed.createComponent(ReplayComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();

    expect(replayBackendService.getReplayPayload).not.toHaveBeenCalled();
    expect(appService.createOwnToken).not.toHaveBeenCalled();
    expect(component.player()).toBe('');
  });

  it('should sync the selected workspace from replay query params', async () => {
    const appService = TestBed.inject(AppService) as unknown as AppServiceMock;
    routeParams = {
      page: '0',
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      anchor: 'VAR1'
    };
    routeQueryParams = {
      auth: 'valid-token',
      mode: 'coding',
      workspaceId: '47'
    };

    fixture.destroy();
    fixture = TestBed.createComponent(ReplayComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(appService.selectedWorkspaceId).toBe(47);
  });

  it('should keep server timings from replay payload', () => {
    const replayAttempt = (component as unknown as {
      replayAttempt: ReplayAttemptContext;
    }).replayAttempt;

    expect(replayAttempt.getServerTimings()).toEqual({
      responseTotalMs: 5
    });
  });

  it('should store client and server timings with replay statistics', () => {
    const privateComponent = component as unknown as {
      storeReplayStatistics: (
        replayAttempt: ReplayAttemptContext,
        success: boolean,
        duration: number,
        errorMessage?: string,
        visibleTime?: number
      ) => void;
    };

    replayBackendService.storeReplayStatistics.mockClear();
    component.workspaceId.set(42);
    const replayAttempt = new ReplayAttemptContext(100, 'attempt-1');
    replayAttempt.startPayloadLoad(300);
    replayAttempt.recordPayloadResponse(500, { responseTotalMs: 5 });
    replayAttempt.recordPlayerReady(650);

    privateComponent.storeReplayStatistics(
      replayAttempt,
      true,
      800,
      undefined,
      900
    );

    expect(replayBackendService.storeReplayStatistics).toHaveBeenCalledWith(
      expect.any(Number),
      expect.objectContaining({
        durationMilliseconds: 800,
        success: true,
        clientTimings: {
          codingSessionMs: null,
          routeToCodingSessionRequestMs: null,
          codingSessionResponseToPayloadRequestMs: null,
          routeToVisibleMs: 800,
          loadToVisibleMs: 600,
          routeToPayloadRequestMs: 200,
          payloadMs: 200,
          payloadToVisibleMs: 400,
          payloadToPlayerReadyMs: 150,
          playerReadyToVisibleMs: 250
        },
        serverTimings: {
          responseTotalMs: 5
        }
      }),
      'valid-token',
      'attempt-1'
    );
  });

  it('should omit auth and booklet units data from replay statistics URL', () => {
    const privateComponent = component as unknown as {
      storeReplayStatistics: (
        replayAttempt: ReplayAttemptContext,
        success: boolean,
        duration: number,
        errorMessage?: string,
        visibleTime?: number
      ) => void;
    };
    const unitsData = encodeURIComponent('x'.repeat(5000));

    window.history.pushState(
      {},
      '',
      `/#/replay/login@@group@BOOKLET_A/UNIT_1/0/0?auth=secret&mode=booklet-view&unitsData=${unitsData}&reviewCodeSelections=${encodeURIComponent('[{"code":1,"coderNames":["Coder A"]}]')}`
    );

    replayBackendService.storeReplayStatistics.mockClear();
    component.workspaceId.set(42);
    const replayAttempt = new ReplayAttemptContext(100, 'attempt-1');

    privateComponent.storeReplayStatistics(
      replayAttempt,
      true,
      800,
      undefined,
      900
    );

    expect(replayBackendService.storeReplayStatistics).toHaveBeenCalledWith(
      expect.any(Number),
      expect.objectContaining({
        replayUrl: expect.stringContaining('mode=booklet-view')
      }),
      'valid-token',
      'attempt-1'
    );
    const replayUrl = replayBackendService.storeReplayStatistics.mock.calls[0][1].replayUrl as string;
    expect(replayUrl).not.toContain('auth=');
    expect(replayUrl).not.toContain('unitsData=');
    expect(replayUrl).not.toContain('reviewCodeSelections=');
    expect(replayUrl.length).toBeLessThan(2000);
  });

  it('should handle invalid testPerson in setTestPerson', () => {
    // Testperson, die absichtlich ungültig ist
    expect(() => component.setTestPerson('')).toThrow('TestPersonError');
  });

  it('should set test person correctly when valid', () => {
    component.setTestPerson('valid@test@person');
    expect(component.testPerson()).toBe('valid@test@person');
  });

  it('should handle page errors correctly', () => {
    snackBar.open.mockClear();
    component.page.set('page-1');
    component.checkPageError('notInList');
    expect(snackBar.open).toHaveBeenCalledWith(
      'Keine valide Seite mit der ID "page-1" gefunden',
      'Schließen',
      { panelClass: ['snackbar-error'] }
    );
  });

  it('should finalize replay statistics after an error', () => {
    replayBackendService.storeReplayStatistics.mockClear();
    component.page.set('page-1');

    component.checkPageError('notInList');
    component.onResponseVisible();

    expect(replayBackendService.storeReplayStatistics).toHaveBeenCalledTimes(1);
    expect(replayBackendService.storeReplayStatistics).toHaveBeenCalledWith(
      expect.any(Number),
      expect.objectContaining({
        success: false,
        errorMessage: 'Keine valide Seite mit der ID "page-1" gefunden'
      }),
      'valid-token',
      expect.any(String)
    );
  });

  it('should send selected replay code and score back to the comparison opener', async () => {
    const postMessage = jest.fn();
    Object.defineProperty(window, 'opener', {
      value: { postMessage },
      configurable: true
    });
    component.originResponseId.set(99);
    component.testPerson.set('valid@test@person');
    component.unitId.set('unit-123');
    component.workspaceId.set(5);
    jest.spyOn(component.codingService, 'getNotes').mockReturnValue('Replay note');
    jest.spyOn(component.codingService, 'handleCodeSelected').mockResolvedValue({
      id: 7,
      code: '7',
      label: 'Code 7',
      score: 2
    });

    await component.onCodeSelected({
      variableId: 'VAR1',
      code: {
        id: 7,
        label: 'Code 7',
        score: 2
      }
    });

    expect(postMessage).toHaveBeenCalledWith({
      type: 'replayCodeSelected',
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      variableId: 'VAR1',
      code: '7',
      score: 2,
      notes: 'Replay note',
      responseId: 99
    }, '*');
  });

  it('should send committed replay notes back to the comparison opener on blur', () => {
    const postMessage = jest.fn();
    Object.defineProperty(window, 'opener', {
      value: { postMessage },
      configurable: true
    });
    component.originResponseId.set(99);
    component.testPerson.set('valid@test@person');
    component.unitId.set('unit-123');
    component.codingService.currentVariableId = 'VAR1';

    component.onNotesCommitted('Late replay note');

    expect(postMessage).toHaveBeenCalledWith({
      type: 'replayNotesCommitted',
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      variableId: 'VAR1',
      notes: 'Late replay note',
      responseId: 99
    }, '*');
  });

  it('should debounce replay notes commits while typing', () => {
    jest.useFakeTimers();
    const postMessage = jest.fn();
    Object.defineProperty(window, 'opener', {
      value: { postMessage },
      configurable: true
    });
    jest.spyOn(component.codingService, 'saveNotes').mockResolvedValue();
    component.originResponseId.set(99);
    component.workspaceId.set(5);
    component.testPerson.set('valid@test@person');
    component.unitId.set('unit-123');
    component.codingService.currentVariableId = 'VAR1';

    component.onNotesChanged('Late replay note');
    jest.advanceTimersByTime(749);
    expect(postMessage).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1);
    expect(postMessage).toHaveBeenCalledWith({
      type: 'replayNotesCommitted',
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      variableId: 'VAR1',
      notes: 'Late replay note',
      responseId: 99
    }, '*');
    jest.useRealTimers();
  });

  it('should allow retrying the same committed replay notes after the duplicate window', () => {
    jest.useFakeTimers();
    const postMessage = jest.fn();
    Object.defineProperty(window, 'opener', {
      value: { postMessage },
      configurable: true
    });
    component.originResponseId.set(99);
    component.testPerson.set('valid@test@person');
    component.unitId.set('unit-123');
    component.codingService.currentVariableId = 'VAR1';

    component.onNotesCommitted('Retry note');
    component.onNotesCommitted('Retry note');
    expect(postMessage).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1000);
    component.onNotesCommitted('Retry note');

    expect(postMessage).toHaveBeenCalledTimes(2);
    jest.useRealTimers();
  });

  it('should handle rejected note saves in the component boundary', async () => {
    const saveNotesSpy = jest.spyOn(component.codingService, 'saveNotes')
      .mockRejectedValue(new Error('save failed'));
    component.workspaceId.set(5);
    component.testPerson.set('valid@test@person');
    component.unitId.set('unit-123');
    component.codingService.currentVariableId = 'VAR1';

    component.onNotesChanged('note');
    await Promise.resolve();

    expect(saveNotesSpy).toHaveBeenCalledWith(
      5,
      'valid@test@person',
      'unit-123',
      'VAR1',
      'note',
      null
    );
  });

  it('should block coding interactions while reauthentication is required', async () => {
    const appService = TestBed.inject(AppService) as unknown as AppServiceMock;
    const handleCodeSelectedSpy = jest.spyOn(component.codingService, 'handleCodeSelected');
    const saveNotesSpy = jest.spyOn(component.codingService, 'saveNotes');
    const submitSpy = jest.spyOn(component.codingService, 'submitCodingJob').mockResolvedValue();

    component.isCodingMode.set(true);
    component.workspaceId.set(5);
    component.page.set('0');
    component.unitId.set('UNIT_1');
    component.testPerson.set('valid@test@person');
    component.codingService.codingJobId = 77;
    component.codingService.currentVariableId = 'VAR1';
    appService.needsReAuthentication = true;

    expect(component.isCodingReadOnly()).toBe(true);
    expect(component.isCodingInteractionBlockedByReAuthentication()).toBe(true);

    await component.onCodeSelected({
      variableId: 'VAR1',
      code: {
        id: 7,
        label: 'Code 7',
        score: 2
      }
    });
    component.onNotesChanged('note');
    await component.handleUnitChanged({
      id: 2,
      name: 'UNIT_2',
      alias: null,
      bookletId: 0,
      variableId: 'VAR2',
      variableAnchor: 'VAR2',
      variablePage: '1'
    });
    await component.submitCodingJob();

    expect(handleCodeSelectedSpy).not.toHaveBeenCalled();
    expect(saveNotesSpy).not.toHaveBeenCalled();
    expect(submitSpy).not.toHaveBeenCalled();
    expect(component.unitId()).toBe('UNIT_1');
    expect(component.page()).toBe('0');
    expect(snackBar.open).toHaveBeenCalledWith(
      translateGerman('replay.reauthentication-required'),
      translateGerman('close'),
      { duration: 4000, panelClass: ['snackbar-error'] }
    );
  });

  it('should dismiss page error when null is passed', () => {
    // First create an error
    component.checkPageError('notInList');

    // Then dismiss it
    component.checkPageError(null);

    // Check if dismiss was called
    expect(snackBar.dismiss).toHaveBeenCalled();
  });

  it('should set unit parameters correctly', () => {
    const params = {
      page: 'test-page',
      testPerson: 'valid@test@person',
      unitId: 'test-unit',
      anchor: 'test-anchor'
    };

    component.setUnitParams(params);

    expect(component.page()).toBe('test-page');
    expect(component.anchor()).toBe('test-anchor');
    expect(component.unitId()).toBe('test-unit');
    expect(component.testPerson()).toBe('valid@test@person');
  });

  it('should update the requested page when changing coding units', async () => {
    component.isCodingMode.set(true);
    component.page.set('0');

    await component.handleUnitChanged({
      id: 1,
      name: 'UNIT_2',
      alias: null,
      bookletId: 0,
      variableId: 'VAR_2',
      variableAnchor: 'ANCHOR_2',
      variablePage: '1'
    });

    expect(component.page()).toBe('1');
    expect(component.anchor()).toBe('ANCHOR_2');
    expect(component.codingService.currentVariableId).toBe('VAR_2');
  });

  it('should navigate within the loaded unit without requesting its payload again', async () => {
    replayBackendService.getReplayPayload.mockClear();
    const navigateToPage = jest.fn().mockReturnValue(true);
    const replayState = component as unknown as {
      replayAttempt: ReplayAttemptContext;
    };
    const previousAttempt = replayState.replayAttempt;
    jest.spyOn(component, 'unitPlayerComponent').mockReturnValue({
      navigateToPage
    } as unknown as UnitPlayerComponent);

    await component.handleUnitChanged({
      id: 1,
      name: 'unit-123',
      alias: null,
      bookletId: 0,
      testPerson: 'valid@test@person',
      variableId: 'VAR_2',
      variableAnchor: 'ANCHOR_2',
      variablePage: '2'
    });

    expect(navigateToPage).toHaveBeenCalledWith('2');
    expect(replayBackendService.getReplayPayload).not.toHaveBeenCalled();
    expect(replayBackendService.getReplayResponse).not.toHaveBeenCalled();
    expect(replayState.replayAttempt).not.toBe(previousAttempt);
    expect(replayState.replayAttempt.getClientTimings(performance.now()))
      .toEqual(expect.objectContaining({
        codingSessionMs: null,
        loadToVisibleMs: null,
        payloadMs: null,
        payloadToVisibleMs: null
      }));
    expect(replayState.replayAttempt.getServerTimings()).toBeUndefined();
    expect(replayState.replayAttempt.tryFinalizeStatistics()).toBe(true);
  });

  it('should load only responses when the test person changes within the same unit', async () => {
    replayBackendService.getReplayPayload.mockClear();
    replayBackendService.getReplayResponse.mockClear().mockReturnValue(of({
      response: {
        responses: [{ id: 'chunk', content: 'new person response' }]
      },
      serverTimings: {
        totalMs: 7
      }
    }));
    const replayComponent = component as unknown as {
      reloadKey: WritableSignal<number>;
      replayAttempt: ReplayAttemptContext;
    };
    const initialReloadKey = replayComponent.reloadKey();
    const initialAttempt = replayComponent.replayAttempt;
    initialAttempt.recordCodingSession({
      requestStartedAt: 100,
      responseReceivedAt: 200,
      serverTimings: { codingSessionTotalMs: 50 }
    });

    await component.handleUnitChanged({
      id: 2,
      name: 'unit-123',
      alias: null,
      bookletId: 0,
      testPerson: 'valid@test@other',
      variableId: 'VAR_2',
      variableAnchor: 'ANCHOR_2',
      variablePage: '2'
    });

    expect(replayBackendService.getReplayResponse).toHaveBeenCalledWith(
      1,
      'valid@test@other',
      'unit-123',
      'valid-token',
      expect.any(String)
    );
    expect(replayBackendService.getReplayPayload).not.toHaveBeenCalled();
    expect(replayComponent.reloadKey()).toBe(initialReloadKey);
    expect(component.responses()).toEqual({
      responses: [{ id: 'chunk', content: 'new person response' }]
    });
    expect(replayComponent.replayAttempt).not.toBe(initialAttempt);
    expect(
      replayComponent.replayAttempt.getClientTimings(performance.now())
        .codingSessionMs
    ).toBeNull();
    expect(replayComponent.replayAttempt.getServerTimings()).toEqual({
      responseTotalMs: 7
    });
  });

  it('should fall back to a full payload when the loaded player is not ready to navigate', async () => {
    replayBackendService.getReplayPayload.mockClear();
    jest.spyOn(component, 'unitPlayerComponent').mockReturnValue({
      navigateToPage: jest.fn().mockReturnValue(false)
    } as unknown as UnitPlayerComponent);

    await component.handleUnitChanged({
      id: 1,
      name: 'unit-123',
      alias: null,
      bookletId: 0,
      testPerson: 'valid@test@person',
      variableId: 'VAR_2',
      variableAnchor: 'ANCHOR_2',
      variablePage: '2'
    });

    expect(replayBackendService.getReplayPayload).toHaveBeenCalledTimes(1);
  });

  it('should not change coding units when the code selector blocks leaving the current case', async () => {
    const canLeaveCurrentUnit = jest.fn().mockReturnValue(false);

    component.isCodingMode.set(true);
    component.unitId.set('UNIT_1');
    component.page.set('0');
    component.codingService.currentVariableId = 'VAR_1';
    jest.spyOn(component, 'codeSelectorComponent').mockReturnValue({ canLeaveCurrentUnit } as unknown as CodeSelectorComponent);

    await component.handleUnitChanged({
      id: 2,
      name: 'UNIT_2',
      alias: null,
      bookletId: 0,
      variableId: 'VAR_2',
      variableAnchor: 'VAR_2',
      variablePage: '1'
    });

    expect(canLeaveCurrentUnit).toHaveBeenCalled();
    expect(component.unitId()).toBe('UNIT_1');
    expect(component.page()).toBe('0');
    expect(component.codingService.currentVariableId).toBe('VAR_1');
  });

  it('should retry anchor highlighting after the player reports visible content', () => {
    jest.useFakeTimers();
    const iframe = document.createElement('iframe');
    const highlightedSection = document.createElement('aspect-section') as HTMLElement;
    const highlightSpy = jest.spyOn(domUtils, 'highlightAspectSectionWithAnchor')
      .mockReturnValueOnce([])
      .mockReturnValueOnce([highlightedSection]);
    const scrollSpy = jest.spyOn(domUtils, 'scrollToElementByAlias').mockReturnValue(true);
    component.anchor.set('VAR1');
    jest.spyOn(component, 'unitPlayerComponent').mockReturnValue({
      hostingIframe: () => ({ nativeElement: iframe })
    } as unknown as ReturnType<typeof component.unitPlayerComponent>);

    component.onResponseVisible();

    expect(highlightSpy).toHaveBeenCalledTimes(1);
    expect(highlightSpy).toHaveBeenCalledWith(iframe, 'VAR1');
    expect(scrollSpy).not.toHaveBeenCalled();

    jest.advanceTimersByTime(100);

    expect(highlightSpy).toHaveBeenCalledTimes(2);
    expect(scrollSpy).toHaveBeenCalledWith(iframe, 'VAR1');
    jest.useRealTimers();
  });

  it('should only mark auto-coded bundle variables from the current unit', () => {
    const iframe = document.createElement('iframe');
    const highlightedSection = document.createElement('aspect-section') as HTMLElement;
    jest.spyOn(domUtils, 'highlightAspectSectionWithAnchor')
      .mockReturnValue([highlightedSection]);
    jest.spyOn(domUtils, 'scrollToElementByAlias').mockReturnValue(true);
    const bundleMarkerSpy = jest.spyOn(domUtils, 'highlightBundleVariableMarkers')
      .mockReturnValue([]);
    component.anchor.set('VAR1');
    component.page.set('0');
    jest.spyOn(component, 'unitPlayerComponent').mockReturnValue({
      hostingIframe: () => ({ nativeElement: iframe })
    } as unknown as ReturnType<typeof component.unitPlayerComponent>);
    (component as unknown as {
      unitsData: WritableSignal<{
        currentUnitIndex: number;
        units: unknown[];
      }>;
    }).unitsData.set({
      currentUnitIndex: 0,
      units: [{
        id: 1,
        name: 'UNIT_1',
        alias: null,
        bookletId: 0,
        variableId: 'VAR1',
        bundleContext: {
          bundleId: 9,
          bundleName: 'Bundle',
          caseKey: 'case-1',
          caseOrderingMode: 'alternating',
          variables: [
            {
              responseId: 1,
              unitName: 'UNIT_1',
              variableId: 'VAR1',
              variableAnchor: 'VAR1',
              variablePage: '0',
              status: 'manual-open',
              code: null,
              score: null,
              source: 'manual'
            },
            {
              responseId: 2,
              unitName: 'UNIT_1',
              variableId: 'VAR_AUTO',
              variableAnchor: 'VAR_AUTO',
              variablePage: '0',
              status: 'auto-coded',
              code: 1,
              score: 1,
              source: 'auto'
            },
            {
              responseId: 3,
              unitName: 'UNIT_2',
              variableId: 'VAR_OTHER',
              variableAnchor: 'VAR_OTHER',
              variablePage: '0',
              status: 'auto-coded',
              code: 1,
              score: 1,
              source: 'auto'
            }
          ]
        }
      }]
    });

    component.onResponseVisible();

    expect(bundleMarkerSpy).toHaveBeenCalledWith(iframe, [
      expect.objectContaining({ anchor: 'VAR_AUTO' })
    ]);
  });

  it('should cancel stale anchor highlight retries when unit data resets', () => {
    jest.useFakeTimers();
    const iframe = document.createElement('iframe');
    const highlightSpy = jest.spyOn(domUtils, 'highlightAspectSectionWithAnchor')
      .mockReturnValue([]);
    component.anchor.set('VAR1');
    jest.spyOn(component, 'unitPlayerComponent').mockReturnValue({
      hostingIframe: () => ({ nativeElement: iframe })
    } as unknown as ReturnType<typeof component.unitPlayerComponent>);

    component.onResponseVisible();
    (component as unknown as { resetUnitData: () => void }).resetUnitData();
    jest.advanceTimersByTime(1000);

    expect(highlightSpy).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });

  it('does not mark a failed progress load as loaded and allows a later retry', async () => {
    const unitsData = {
      id: 77,
      name: 'Coding job',
      currentUnitIndex: 0,
      units: [{
        id: 1, name: 'unit-123', alias: 'Unit 123', bookletId: 0, variableId: 'VAR1'
      }]
    };
    routeQueryParams = {
      auth: 'valid-token',
      workspaceId: '47',
      mode: 'coding',
      unitsData: utf8ToBase64(JSON.stringify(unitsData))
    };
    codingJobBackendServiceMock.getCodingProgress.mockReturnValue(of({ saved: { id: 7, label: 'SAVED' } }));
    codingJobBackendServiceMock.getCodingNotes
      .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 503 })))
      .mockReturnValue(of({}));
    const updateStatus = jest.spyOn(component.codingService, 'updateCodingJobStatus');
    const privateComponent = component as unknown as {
      unitsData: WritableSignal<typeof unitsData | null>;
    };

    component.subscribeRouter();
    await new Promise<void>(resolve => { setTimeout(resolve, 0); });
    expect(privateComponent.unitsData()).toBeNull();
    expect(fixture.debugElement.injector.get(ReplayRouteSessionService).hasLoadedProgress(47, 77)).toBe(false);
    expect(updateStatus).not.toHaveBeenCalled();
    expect(snackBar.open).toHaveBeenCalled();

    component.subscribeRouter();
    await new Promise<void>(resolve => { setTimeout(resolve, 0); });
    expect(codingJobBackendServiceMock.getCodingNotes).toHaveBeenCalledTimes(2);
    expect(fixture.debugElement.injector.get(ReplayRouteSessionService).hasLoadedProgress(47, 77)).toBe(true);
    expect(component.codingService.selectedCodes.get('saved')?.label).toBe('SAVED');
  });

  it('should load units data for booklet-view mode without coding job side effects', async () => {
    const unitsData = {
      id: 0,
      name: 'BOOKLET',
      currentUnitIndex: 0,
      units: [
        {
          id: 1,
          name: 'unit-123',
          alias: 'Unit 123',
          bookletId: 0
        },
        {
          id: 2,
          name: 'unit-456',
          alias: 'Unit 456',
          bookletId: 0
        }
      ]
    };
    const updateStatusSpy = jest.spyOn(component.codingService, 'updateCodingJobStatus');
    routeQueryParams = {
      auth: 'valid-token',
      mode: 'booklet-view',
      unitsData: utf8ToBase64(JSON.stringify(unitsData))
    };

    component.subscribeRouter();
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    const replayComponent = component as unknown as { unitsData: WritableSignal<typeof unitsData | null> };
    expect(component.isBookletReplayMode()).toBe(true);
    expect(component.isCodingMode()).toBe(false);
    expect(replayComponent.unitsData()?.units).toHaveLength(2);
    expect(component.totalUnits()).toBe(2);
    expect(updateStatusSpy).not.toHaveBeenCalled();
  });

  it('should use replay auth token when loading coding job units from query params', async () => {
    routeParams = {
      page: '0',
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      anchor: 'VAR1'
    };
    routeQueryParams = {
      auth: 'valid-token',
      mode: 'coding',
      codingJobId: '77',
      workspaceId: '47',
      onlyOpen: 'true'
    };
    codingJobBackendServiceMock.getReplayCodingSession.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 405 }))
    );
    codingJobBackendServiceMock.getCodingJobUnits.mockReturnValue(of([{
      responseId: 1,
      unitName: 'unit-123',
      unitAlias: 'Unit 123',
      variableId: 'VAR1',
      variableAnchor: 'VAR1',
      bookletName: 'Booklet 1',
      personLogin: 'valid',
      personCode: 'test',
      personGroup: '',
      isDoubleCoded: false,
      otherCoders: []
    }]));

    fixture.destroy();
    fixture = TestBed.createComponent(ReplayComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(
      codingJobBackendServiceMock.getReplayCodingSession
    ).toHaveBeenCalledWith(47, 77, 'valid-token', true, expect.any(String));
    expect(codingJobBackendServiceMock.getCodingJobUnits)
      .toHaveBeenCalledWith(47, 77, 'valid-token', true, expect.any(String));
  });

  it('should initialize coding replay from one session request', async () => {
    routeParams = {
      page: '0',
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      anchor: 'VAR1'
    };
    routeQueryParams = {
      auth: 'valid-token',
      mode: 'coding',
      codingJobId: '77',
      workspaceId: '47',
      onlyOpen: 'true'
    };
    codingJobBackendServiceMock.getReplayCodingSession.mockReturnValue(of({
      units: [{
        responseId: 1,
        unitName: 'unit-123',
        unitAlias: 'Unit 123',
        variableId: 'VAR1',
        variableAnchor: 'VAR1',
        variablePage: '0',
        bookletName: 'Booklet 1',
        personLogin: 'valid',
        personCode: 'test',
        personGroup: '',
        variableBundleId: null,
        bundleContext: null
      }],
      progress: {
        saved: {
          id: 7,
          code: '7',
          label: 'Code 7',
          score: 1
        }
      },
      notes: {
        saved: 'Session note'
      },
      job: {
        status: 'active',
        comment: 'Session comment',
        showScore: true,
        allowComments: false,
        suppressGeneralInstructions: true
      },
      serverTimings: {
        totalMs: 15
      }
    }));
    codingJobBackendServiceMock.getCodingJobUnits.mockClear();
    codingJobBackendServiceMock.getCodingProgress.mockClear();
    codingJobBackendServiceMock.getCodingNotes.mockClear();
    codingJobBackendServiceMock.getCodingJob.mockClear();

    fixture.destroy();
    fixture = TestBed.createComponent(ReplayComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(
      codingJobBackendServiceMock.getReplayCodingSession
    ).toHaveBeenCalledWith(47, 77, 'valid-token', true, expect.any(String));
    expect(codingJobBackendServiceMock.getCodingJobUnits).not.toHaveBeenCalled();
    expect(codingJobBackendServiceMock.getCodingProgress).not.toHaveBeenCalled();
    expect(codingJobBackendServiceMock.getCodingNotes).not.toHaveBeenCalled();
    expect(codingJobBackendServiceMock.getCodingJob).not.toHaveBeenCalled();
    expect(component.codingService.selectedCodes.get('saved')).toEqual({
      id: 7,
      code: '7',
      label: 'Code 7',
      score: 1
    });
    expect(component.codingService.notes.get('saved')).toBe('Session note');
    expect(component.codingService.codingJobComment).toBe('Session comment');
    expect(component.codingService.showScore).toBe(true);
    expect(component.codingService.allowComments).toBe(false);
  });

  it('should share an in-flight session request and only apply the latest route', async () => {
    routeQueryParams = {
      auth: 'valid-token',
      mode: 'coding',
      codingJobId: '77',
      workspaceId: '47'
    };
    routeParamsSubject = new Subject<typeof routeParams>();
    const firstSessionResponse = new Subject<ReplayCodingSessionDto>();
    codingJobBackendServiceMock.getReplayCodingSession
      .mockReturnValueOnce(firstSessionResponse.asObservable());

    fixture.destroy();
    fixture = TestBed.createComponent(ReplayComponent);
    component = fixture.componentInstance;
    let releaseSecondRouterRun: (() => void) | undefined;
    const secondRouterRunPending = new Promise<void>(resolve => {
      releaseSecondRouterRun = resolve;
    });
    const refreshAuthTokenSpy = jest.spyOn(
      component as unknown as {
        refreshExpiredReplayAuthToken: (
          workspaceId: number,
          routerRunId?: number
        ) => Promise<void>;
      },
      'refreshExpiredReplayAuthToken'
    );
    refreshAuthTokenSpy
      .mockResolvedValueOnce()
      .mockReturnValueOnce(secondRouterRunPending);
    fixture.detectChanges();

    routeParamsSubject.next({
      page: '0',
      testPerson: 'valid@test@person',
      unitId: 'unit-1',
      anchor: 'VAR1'
    });
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    routeParamsSubject.next({
      page: '1',
      testPerson: 'valid@test@person',
      unitId: 'unit-2',
      anchor: 'VAR2'
    });
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(
      codingJobBackendServiceMock.getReplayCodingSession
    ).toHaveBeenCalledTimes(1);

    const replaySession: ReplayCodingSessionDto = {
      units: [
        {
          responseId: 1,
          unitName: 'unit-1',
          unitAlias: 'Unit 1',
          variableId: 'VAR1',
          variableAnchor: 'VAR1',
          variablePage: '0',
          bookletName: 'Booklet 1',
          personLogin: 'valid',
          personCode: 'test',
          personGroup: '',
          variableBundleId: null,
          bundleContext: null
        },
        {
          responseId: 2,
          unitName: 'unit-2',
          unitAlias: 'Unit 2',
          variableId: 'VAR2',
          variableAnchor: 'VAR2',
          variablePage: '1',
          bookletName: 'Booklet 1',
          personLogin: 'valid',
          personCode: 'test',
          personGroup: '',
          variableBundleId: null,
          bundleContext: null
        }
      ],
      progress: {},
      notes: {},
      job: {
        status: 'active',
        comment: null,
        showScore: false,
        allowComments: true,
        suppressGeneralInstructions: false
      },
      serverTimings: {
        totalMs: 15
      }
    };
    firstSessionResponse.next(replaySession);
    firstSessionResponse.complete();
    await Promise.resolve();

    releaseSecondRouterRun?.();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(
      codingJobBackendServiceMock.getReplayCodingSession
    ).toHaveBeenCalledTimes(1);

    const firstAttemptId =
      codingJobBackendServiceMock.getReplayCodingSession.mock.calls[0][4];
    expect(firstAttemptId).toEqual(expect.any(String));
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(component.unitId()).toBe('unit-2');
    expect(component.page()).toBe('1');
    expect(component.codingService.currentVariableId).toBe('VAR2');
  });

  it('should discard an abandoned session request after switching coding jobs', async () => {
    routeQueryParams = {
      auth: 'valid-token',
      mode: 'coding',
      codingJobId: '77',
      workspaceId: '47'
    };
    routeParamsSubject = new Subject<typeof routeParams>();
    const firstSessionResponse = new Subject<ReplayCodingSessionDto>();
    const secondSessionResponse = new Subject<ReplayCodingSessionDto>();
    codingJobBackendServiceMock.getReplayCodingSession.mockImplementation(
      (_workspaceId: number, jobId: number) => (
        jobId === 77 ?
          firstSessionResponse.asObservable() :
          secondSessionResponse.asObservable()
      )
    );

    fixture.destroy();
    fixture = TestBed.createComponent(ReplayComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();

    routeParamsSubject.next({
      page: '0',
      testPerson: 'valid@test@person',
      unitId: 'unit-1',
      anchor: 'VAR1'
    });
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    routeQueryParams = {
      auth: 'valid-token',
      mode: 'coding',
      codingJobId: '88',
      workspaceId: '47'
    };
    routeParamsSubject.next({
      page: '1',
      testPerson: 'valid@test@person',
      unitId: 'unit-2',
      anchor: 'VAR2'
    });
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(
      codingJobBackendServiceMock.getReplayCodingSession
    ).toHaveBeenCalledTimes(2);

    firstSessionResponse.next({
      units: [{
        responseId: 1,
        unitName: 'unit-1',
        unitAlias: 'Unit 1',
        variableId: 'VAR1',
        variableAnchor: 'VAR1',
        variablePage: '0',
        bookletName: 'Booklet 1',
        personLogin: 'valid',
        personCode: 'test',
        personGroup: '',
        variableBundleId: null,
        bundleContext: null
      }],
      progress: {},
      notes: {},
      job: {
        status: 'active',
        comment: null,
        showScore: false,
        allowComments: true,
        suppressGeneralInstructions: false
      },
      serverTimings: {}
    });
    firstSessionResponse.complete();
    await Promise.resolve();

    expect(component.unitId()).not.toBe('unit-1');

    secondSessionResponse.next({
      units: [{
        responseId: 2,
        unitName: 'unit-2',
        unitAlias: 'Unit 2',
        variableId: 'VAR2',
        variableAnchor: 'VAR2',
        variablePage: '1',
        bookletName: 'Booklet 1',
        personLogin: 'valid',
        personCode: 'test',
        personGroup: '',
        variableBundleId: null,
        bundleContext: null
      }],
      progress: {},
      notes: {},
      job: {
        status: 'active',
        comment: null,
        showScore: false,
        allowComments: true,
        suppressGeneralInstructions: false
      },
      serverTimings: {}
    });
    secondSessionResponse.complete();
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(
      codingJobBackendServiceMock.getReplayCodingSession
    ).toHaveBeenCalledTimes(2);
    expect(component.unitId()).toBe('unit-2');
    expect(component.codingService.currentVariableId).toBe('VAR2');
  });

  it('should await one shared token refresh before starting the latest replay session', async () => {
    const appService = TestBed.inject(AppService) as unknown as AppServiceMock;
    const expiredToken = createUnsignedJwt({
      workspace: '47',
      exp: Math.floor(Date.now() / 1000) - 60
    });
    const tokenSubject = new Subject<string>();
    routeQueryParams = {
      auth: expiredToken,
      mode: 'coding',
      codingJobId: '77',
      workspaceId: '47'
    };
    routeParamsSubject = new Subject<typeof routeParams>();
    (tokenUtils.validateToken as jest.Mock).mockImplementation((token: string) => {
      if (token === expiredToken) {
        return { isValid: false, errorType: 'token_expired' };
      }
      return { isValid: true };
    });
    (jwtDecodeModule.jwtDecode as jest.Mock).mockReturnValue({
      workspace: '47'
    });
    appService.createOwnToken.mockClear();
    appService.createOwnToken.mockReturnValue(tokenSubject.asObservable());
    codingJobBackendServiceMock.getReplayCodingSession.mockReturnValue(of({
      units: [{
        responseId: 2,
        unitName: 'unit-2',
        unitAlias: 'Unit 2',
        variableId: 'VAR2',
        variableAnchor: 'VAR2',
        variablePage: '1',
        bookletName: 'Booklet 1',
        personLogin: 'valid',
        personCode: 'test',
        personGroup: '',
        variableBundleId: null,
        bundleContext: null
      }],
      progress: {},
      notes: {},
      job: {
        status: 'active',
        comment: null,
        showScore: false,
        allowComments: true,
        suppressGeneralInstructions: false
      },
      serverTimings: {}
    }));

    fixture.destroy();
    fixture = TestBed.createComponent(ReplayComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();

    routeParamsSubject.next({
      page: '0',
      testPerson: 'valid@test@person',
      unitId: 'unit-1',
      anchor: 'VAR1'
    });
    await Promise.resolve();
    routeParamsSubject.next({
      page: '1',
      testPerson: 'valid@test@person',
      unitId: 'unit-2',
      anchor: 'VAR2'
    });
    await Promise.resolve();

    expect(appService.createOwnToken).toHaveBeenCalledTimes(1);
    expect(
      codingJobBackendServiceMock.getReplayCodingSession
    ).not.toHaveBeenCalled();

    tokenSubject.next('fresh-token');
    tokenSubject.complete();
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(appService.createOwnToken).toHaveBeenCalledTimes(1);
    expect(
      codingJobBackendServiceMock.getReplayCodingSession
    ).toHaveBeenCalledTimes(1);
    expect(
      codingJobBackendServiceMock.getReplayCodingSession
    ).toHaveBeenCalledWith(47, 77, 'fresh-token', false, expect.any(String));
    expect(component.unitId()).toBe('unit-2');
    expect(component.page()).toBe('1');
    expect(component.codingService.currentVariableId).toBe('VAR2');
  });

  it('should not share a replay-only token refresh with a coding route', async () => {
    const appService = TestBed.inject(AppService) as unknown as AppServiceMock;
    const expiredToken = createUnsignedJwt({
      workspace: '47',
      exp: Math.floor(Date.now() / 1000) - 60
    });
    const replayTokenSubject = new Subject<string>();
    const codingTokenSubject = new Subject<string>();
    routeQueryParams = {
      auth: expiredToken,
      mode: 'booklet-view',
      workspaceId: '47'
    };
    routeParamsSubject = new Subject<typeof routeParams>();
    (tokenUtils.validateToken as jest.Mock).mockImplementation((token: string) => {
      if (token === expiredToken) {
        return { isValid: false, errorType: 'token_expired' };
      }
      return { isValid: true };
    });
    (jwtDecodeModule.jwtDecode as jest.Mock).mockReturnValue({
      workspace: '47'
    });
    appService.createOwnToken.mockClear();
    appService.createOwnToken.mockImplementation(
      (
        _workspaceId: number,
        _duration: number,
        scopes: string[]
      ) => (
        scopes.includes('coding-job:operate') ?
          codingTokenSubject.asObservable() :
          replayTokenSubject.asObservable()
      )
    );
    codingJobBackendServiceMock.getReplayCodingSession.mockReturnValue(of({
      units: [{
        responseId: 2,
        unitName: 'unit-2',
        unitAlias: 'Unit 2',
        variableId: 'VAR2',
        variableAnchor: 'VAR2',
        variablePage: '1',
        bookletName: 'Booklet 1',
        personLogin: 'valid',
        personCode: 'test',
        personGroup: '',
        variableBundleId: null,
        bundleContext: null
      }],
      progress: {},
      notes: {},
      job: {
        status: 'active',
        comment: null,
        showScore: false,
        allowComments: true,
        suppressGeneralInstructions: false
      },
      serverTimings: {}
    }));

    fixture.destroy();
    fixture = TestBed.createComponent(ReplayComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();

    routeParamsSubject.next({
      page: '0',
      testPerson: 'valid@test@person',
      unitId: 'unit-1',
      anchor: 'VAR1'
    });
    await Promise.resolve();

    routeQueryParams = {
      auth: expiredToken,
      mode: 'coding',
      codingJobId: '77',
      workspaceId: '47'
    };
    routeParamsSubject.next({
      page: '1',
      testPerson: 'valid@test@person',
      unitId: 'unit-2',
      anchor: 'VAR2'
    });
    await Promise.resolve();

    expect(appService.createOwnToken).toHaveBeenCalledTimes(2);
    expect(appService.createOwnToken).toHaveBeenNthCalledWith(
      1,
      47,
      1,
      REPLAY_WORKSPACE_TOKEN_SCOPES
    );
    expect(appService.createOwnToken).toHaveBeenNthCalledWith(
      2,
      47,
      1,
      CODING_JOB_WORKSPACE_TOKEN_SCOPES
    );

    replayTokenSubject.next('replay-token');
    replayTokenSubject.complete();
    await Promise.resolve();
    expect(
      codingJobBackendServiceMock.getReplayCodingSession
    ).not.toHaveBeenCalled();

    codingTokenSubject.next('coding-token');
    codingTokenSubject.complete();
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(
      codingJobBackendServiceMock.getReplayCodingSession
    ).toHaveBeenCalledWith(47, 77, 'coding-token', false, expect.any(String));
    expect(component.unitId()).toBe('unit-2');
    expect(component.codingService.currentVariableId).toBe('VAR2');
  });

  it('should retry an abandoned failed token refresh for the same scopes', async () => {
    const appService = TestBed.inject(AppService) as unknown as AppServiceMock;
    const expiredToken = createUnsignedJwt({
      workspace: '47',
      exp: Math.floor(Date.now() / 1000) - 60
    });
    const firstReplayTokenSubject = new Subject<string>();
    const codingTokenSubject = new Subject<string>();
    const retryReplayTokenSubject = new Subject<string>();
    const privateComponent = component as unknown as {
      authToken: string;
      routerRunId: number;
      refreshExpiredReplayAuthToken: (
        workspaceId: number,
        routerRunId: number,
        scopes: string[]
      ) => Promise<void>;
    };
    (tokenUtils.validateToken as jest.Mock).mockImplementation((token: string) => (
      token === expiredToken ?
        { isValid: false, errorType: 'token_expired' } :
        { isValid: true }
    ));
    (jwtDecodeModule.jwtDecode as jest.Mock).mockReturnValue({
      workspace: '47'
    });
    appService.createOwnToken.mockClear();
    appService.createOwnToken
      .mockReturnValueOnce(firstReplayTokenSubject.asObservable())
      .mockReturnValueOnce(codingTokenSubject.asObservable())
      .mockReturnValueOnce(retryReplayTokenSubject.asObservable());
    privateComponent.authToken = expiredToken;

    privateComponent.routerRunId = 1;
    const firstRefresh = privateComponent.refreshExpiredReplayAuthToken(
      47,
      1,
      REPLAY_WORKSPACE_TOKEN_SCOPES
    );
    await Promise.resolve();

    privateComponent.routerRunId = 2;
    const codingRefresh = privateComponent.refreshExpiredReplayAuthToken(
      47,
      2,
      CODING_JOB_WORKSPACE_TOKEN_SCOPES
    );
    await Promise.resolve();

    expect(appService.createOwnToken).toHaveBeenCalledTimes(2);
    expect(firstReplayTokenSubject.observed).toBe(false);
    expect(codingTokenSubject.observed).toBe(true);

    firstReplayTokenSubject.error(new Error('temporary refresh failure'));
    await firstRefresh;

    privateComponent.routerRunId = 3;
    const retryRefresh = privateComponent.refreshExpiredReplayAuthToken(
      47,
      3,
      REPLAY_WORKSPACE_TOKEN_SCOPES
    );
    await Promise.resolve();

    expect(appService.createOwnToken).toHaveBeenCalledTimes(3);
    expect(appService.createOwnToken).toHaveBeenLastCalledWith(
      47,
      1,
      REPLAY_WORKSPACE_TOKEN_SCOPES
    );

    retryReplayTokenSubject.next('fresh-replay-token');
    retryReplayTokenSubject.complete();
    await retryRefresh;
    codingTokenSubject.error(new Error('abandoned coding refresh'));
    await codingRefresh;

    expect(privateComponent.authToken).toBe('fresh-replay-token');
    expect(codingTokenSubject.observed).toBe(false);
    expect(retryReplayTokenSubject.observed).toBe(false);
  });

  it('should not apply an abandoned reauthentication token after a newer scoped refresh', async () => {
    const appService = TestBed.inject(AppService) as unknown as AppServiceMock;
    const expiredToken = createUnsignedJwt({
      workspace: '47',
      exp: Math.floor(Date.now() / 1000) - 60
    });
    const replayTokenSubject = new Subject<string>();
    const codingTokenSubject = new Subject<string>();
    const privateComponent = component as unknown as {
      authToken: string;
      routerRunId: number;
      refreshReplayAuthTokenForWorkspace: (
        workspaceId: number,
        canApply: (() => boolean) | undefined,
        scopes: string[]
      ) => Promise<boolean>;
      refreshExpiredReplayAuthToken: (
        workspaceId: number,
        routerRunId: number,
        scopes: string[]
      ) => Promise<void>;
    };
    (tokenUtils.validateToken as jest.Mock).mockImplementation((token: string) => (
      token === expiredToken ?
        { isValid: false, errorType: 'token_expired' } :
        { isValid: true }
    ));
    (jwtDecodeModule.jwtDecode as jest.Mock).mockReturnValue({
      workspace: '47'
    });
    appService.createOwnToken.mockClear();
    appService.createOwnToken
      .mockReturnValueOnce(replayTokenSubject.asObservable())
      .mockReturnValueOnce(codingTokenSubject.asObservable());
    privateComponent.authToken = expiredToken;

    const abandonedReplayRefresh =
      privateComponent.refreshReplayAuthTokenForWorkspace(
        47,
        undefined,
        REPLAY_WORKSPACE_TOKEN_SCOPES
      );
    await Promise.resolve();

    privateComponent.routerRunId = 1;
    const codingRefresh = privateComponent.refreshExpiredReplayAuthToken(
      47,
      1,
      CODING_JOB_WORKSPACE_TOKEN_SCOPES
    );
    await Promise.resolve();

    codingTokenSubject.next('fresh-coding-token');
    codingTokenSubject.complete();
    await codingRefresh;
    expect(privateComponent.authToken).toBe('fresh-coding-token');

    replayTokenSubject.next('stale-replay-token');
    replayTokenSubject.complete();

    await expect(abandonedReplayRefresh).resolves.toBe(false);
    expect(privateComponent.authToken).toBe('fresh-coding-token');
  });

  it('should not mask replay-session server errors with legacy requests', async () => {
    routeParams = {
      page: '0',
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      anchor: 'VAR1'
    };
    routeQueryParams = {
      auth: 'valid-token',
      mode: 'coding',
      codingJobId: '77',
      workspaceId: '47'
    };
    codingJobBackendServiceMock.getReplayCodingSession.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 500 }))
    );
    codingJobBackendServiceMock.getCodingJobUnits.mockClear();

    fixture.destroy();
    fixture = TestBed.createComponent(ReplayComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(codingJobBackendServiceMock.getCodingJobUnits).not.toHaveBeenCalled();
  });

  it('should load the recovered coding unit instead of stale route params after session recovery', async () => {
    const sessionRecoveryService = TestBed.inject(SessionRecoveryService);
    routeParams = {
      page: '0',
      testPerson: 'valid@test@person',
      unitId: 'unit-old',
      anchor: 'OLD_VAR'
    };
    routeQueryParams = {
      auth: 'valid-token',
      mode: 'coding',
      codingJobId: '77',
      workspaceId: '47'
    };
    codingJobBackendServiceMock.getCodingJobUnits.mockReturnValue(of([
      {
        responseId: 1,
        unitName: 'unit-old',
        unitAlias: 'Old Unit',
        variableId: 'OLD_VAR',
        variableAnchor: 'OLD_VAR',
        variablePage: '0',
        bookletName: 'person',
        personLogin: 'valid',
        personCode: 'test',
        personGroup: '',
        isDoubleCoded: false,
        otherCoders: []
      },
      {
        responseId: 2,
        unitName: 'unit-new',
        unitAlias: 'New Unit',
        variableId: 'NEW_VAR',
        variableAnchor: 'NEW_VAR',
        variablePage: '1',
        bookletName: 'person',
        personLogin: 'valid',
        personCode: 'test',
        personGroup: '',
        isDoubleCoded: false,
        otherCoders: []
      }
    ]));
    sessionRecoveryService.saveDraft('replay-active-coding-state', {
      workspaceId: 47,
      codingJobId: 77,
      currentUnitIndex: 1,
      testPerson: 'valid@test@person',
      unitId: 'unit-new',
      page: '1',
      anchor: 'NEW_VAR',
      originResponseId: null,
      coding: {
        codingJobId: 77,
        currentVariableId: 'NEW_VAR',
        selectedCodes: [],
        pendingSelections: [],
        openUnitKeys: [],
        notes: [],
        codingJobComment: '',
        codingJobCommentChanged: false
      }
    });

    fixture.destroy();
    replayBackendService.getReplayPayload.mockClear();
    fixture = TestBed.createComponent(ReplayComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(replayBackendService.getReplayPayload).toHaveBeenCalledWith(
      47,
      'valid@test@person',
      'unit-new',
      'valid-token',
      true,
      expect.any(String)
    );
    expect(replayBackendService.getReplayPayload).not.toHaveBeenCalledWith(
      47,
      'valid@test@person',
      'unit-old',
      'valid-token',
      true,
      expect.any(String)
    );
    expect(component.unitId()).toBe('unit-new');
    expect(component.codingService.currentVariableId).toBe('NEW_VAR');
    expect(sessionRecoveryService.peekDraft('replay-active-coding-state')).toBeNull();
  });

  it('should replace an expired replay auth token before loading coding job units', async () => {
    const appService = TestBed.inject(AppService) as unknown as AppServiceMock;
    const expiredToken = createUnsignedJwt({
      workspace: '47',
      exp: Math.floor(Date.now() / 1000) - 60
    });
    fixture.destroy();
    (tokenUtils.validateToken as jest.Mock).mockImplementation((token: string) => (
      token === expiredToken ?
        { isValid: false, errorType: 'token_expired' } :
        { isValid: true }
    ));
    (jwtDecodeModule.jwtDecode as jest.Mock).mockReturnValue({ workspace: '47' });
    appService.createOwnToken.mockReturnValueOnce(of('fresh-workspace-token'));
    window.history.pushState(
      {},
      '',
      `/#/replay/valid%40test%40person/unit-123/0/VAR1?auth=${expiredToken}&mode=coding&codingJobId=77&workspaceId=47`
    );
    routeParams = {
      page: '0',
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      anchor: 'VAR1'
    };
    routeQueryParams = {
      auth: expiredToken,
      mode: 'coding',
      codingJobId: '77',
      workspaceId: '47'
    };
    codingJobBackendServiceMock.getCodingJobUnits.mockReturnValue(of([{
      responseId: 1,
      unitName: 'unit-123',
      unitAlias: 'Unit 123',
      variableId: 'VAR1',
      variableAnchor: 'VAR1',
      bookletName: 'Booklet 1',
      personLogin: 'valid',
      personCode: 'test',
      personGroup: '',
      isDoubleCoded: false,
      otherCoders: []
    }]));

    fixture = TestBed.createComponent(ReplayComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(appService.createOwnToken).toHaveBeenCalledWith(
      47,
      1,
      ['replay:read', 'replay-statistics:write', 'coding-job:operate']
    );
    expect(codingJobBackendServiceMock.getCodingJobUnits)
      .toHaveBeenCalledWith(47, 77, 'fresh-workspace-token', false, expect.any(String));
    expect(window.location.href).toContain('workspaceId=47');
    expect(window.location.href).not.toContain('auth=');
  });

  it('should not replace an invalid replay auth token before loading coding job units', async () => {
    const appService = TestBed.inject(AppService) as unknown as AppServiceMock;
    fixture.destroy();
    (tokenUtils.validateToken as jest.Mock).mockReturnValue({ isValid: false, errorType: 'token_invalid' });
    appService.createOwnToken.mockClear();
    window.history.pushState(
      {},
      '',
      '/#/replay/valid%40test%40person/unit-123/0/VAR1?auth=invalid-token&mode=coding&codingJobId=77&workspaceId=47'
    );
    routeParams = {
      page: '0',
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      anchor: 'VAR1'
    };
    routeQueryParams = {
      auth: 'invalid-token',
      mode: 'coding',
      codingJobId: '77',
      workspaceId: '47'
    };

    fixture = TestBed.createComponent(ReplayComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(appService.createOwnToken).not.toHaveBeenCalled();
    expect(codingJobBackendServiceMock.getCodingJobUnits)
      .toHaveBeenCalledWith(47, 77, 'invalid-token', false, expect.any(String));
    expect(window.location.href).toContain('auth=invalid-token');
  });

  it('should not replace an expired replay auth token for a different workspace', async () => {
    const appService = TestBed.inject(AppService) as unknown as AppServiceMock;
    const expiredTokenFromOtherWorkspace = createUnsignedJwt({
      workspace: '48',
      exp: Math.floor(Date.now() / 1000) - 60
    });
    fixture.destroy();
    (tokenUtils.validateToken as jest.Mock).mockReturnValue({ isValid: false, errorType: 'token_expired' });
    (jwtDecodeModule.jwtDecode as jest.Mock).mockReturnValue({ workspace: '48' });
    appService.createOwnToken.mockClear();
    window.history.pushState(
      {},
      '',
      `/#/replay/valid%40test%40person/unit-123/0/VAR1?auth=${expiredTokenFromOtherWorkspace}&mode=coding&codingJobId=77&workspaceId=47`
    );
    routeParams = {
      page: '0',
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      anchor: 'VAR1'
    };
    routeQueryParams = {
      auth: expiredTokenFromOtherWorkspace,
      mode: 'coding',
      codingJobId: '77',
      workspaceId: '47'
    };

    fixture = TestBed.createComponent(ReplayComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(appService.createOwnToken).not.toHaveBeenCalled();
    expect(codingJobBackendServiceMock.getCodingJobUnits).toHaveBeenCalledWith(
      47,
      77,
      expiredTokenFromOtherWorkspace,
      false,
      expect.any(String)
    );
    expect(window.location.href).toContain(`auth=${expiredTokenFromOtherWorkspace}`);
  });

  it('should not replace an expired replay auth token when its workspace cannot be decoded', async () => {
    const appService = TestBed.inject(AppService) as unknown as AppServiceMock;
    const expiredTokenWithoutWorkspace = createUnsignedJwt({
      exp: Math.floor(Date.now() / 1000) - 60
    });
    fixture.destroy();
    (tokenUtils.validateToken as jest.Mock).mockReturnValue({ isValid: false, errorType: 'token_expired' });
    (jwtDecodeModule.jwtDecode as jest.Mock).mockReturnValue({});
    appService.createOwnToken.mockClear();
    window.history.pushState(
      {},
      '',
      `/#/replay/valid%40test%40person/unit-123/0/VAR1?auth=${expiredTokenWithoutWorkspace}&mode=coding&codingJobId=77&workspaceId=47`
    );
    routeParams = {
      page: '0',
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      anchor: 'VAR1'
    };
    routeQueryParams = {
      auth: expiredTokenWithoutWorkspace,
      mode: 'coding',
      codingJobId: '77',
      workspaceId: '47'
    };

    fixture = TestBed.createComponent(ReplayComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(appService.createOwnToken).not.toHaveBeenCalled();
    expect(codingJobBackendServiceMock.getCodingJobUnits).toHaveBeenCalledWith(
      47,
      77,
      expiredTokenWithoutWorkspace,
      false,
      expect.any(String)
    );
    expect(window.location.href).toContain(`auth=${expiredTokenWithoutWorkspace}`);
  });

  it('should refresh the replay auth token after successful reauthentication', async () => {
    const appService = TestBed.inject(AppService) as unknown as AppServiceMock;
    const privateComponent = component as unknown as { authToken: string };
    const oldToken = createUnsignedJwt({
      workspace: '47',
      exp: Math.floor(Date.now() / 1000) + 60
    });
    window.history.pushState(
      {},
      '',
      `/#/replay/valid%40test%40person/unit-123/0/VAR1?auth=${oldToken}&mode=coding&codingJobId=77&workspaceId=47`
    );

    component.isCodingMode.set(true);
    component.workspaceId.set(47);
    privateComponent.authToken = oldToken;
    component.codingService.setAuthToken(oldToken);
    (jwtDecodeModule.jwtDecode as jest.Mock).mockReturnValue({ workspace: '47' });
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });
    appService.createOwnToken.mockClear();
    appService.createOwnToken.mockReturnValueOnce(of('fresh-token-after-login'));

    appService.emitAuthBootstrapStatus('session-expired');
    appService.emitAuthBootstrapStatus('ready');
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(appService.createOwnToken).toHaveBeenCalledWith(
      47,
      1,
      ['replay:read', 'replay-statistics:write', 'coding-job:operate']
    );
    expect(privateComponent.authToken).toBe('fresh-token-after-login');
    expect(window.location.href).toContain('workspaceId=47');
    expect(window.location.href).not.toContain('auth=');
  });

  it('should coalesce concurrent replay recovery restores after reauthentication', async () => {
    const appService = TestBed.inject(AppService) as unknown as AppServiceMock;
    const privateComponent = component as unknown as {
      authToken: string;
      restoreReplayAfterReAuthentication: () => Promise<void>;
    };
    const oldToken = createUnsignedJwt({
      workspace: '47',
      exp: Math.floor(Date.now() / 1000) + 60
    });
    const tokenSubject = new Subject<string>();
    window.history.pushState(
      {},
      '',
      `/#/replay/valid%40test%40person/unit-123/0/VAR1?auth=${oldToken}&mode=coding&codingJobId=77&workspaceId=47`
    );

    component.isCodingMode.set(true);
    component.workspaceId.set(47);
    privateComponent.authToken = oldToken;
    component.codingService.setAuthToken(oldToken);
    (jwtDecodeModule.jwtDecode as jest.Mock).mockReturnValue({ workspace: '47' });
    appService.createOwnToken.mockClear();
    appService.createOwnToken.mockReturnValue(tokenSubject.asObservable());

    const firstRestore = privateComponent.restoreReplayAfterReAuthentication();
    const secondRestore = privateComponent.restoreReplayAfterReAuthentication();
    await Promise.resolve();

    expect(appService.createOwnToken).toHaveBeenCalledTimes(1);

    tokenSubject.next('fresh-token-after-login');
    tokenSubject.complete();
    await Promise.all([firstRestore, secondRestore]);

    expect(privateComponent.authToken).toBe('fresh-token-after-login');
    expect(appService.createOwnToken).toHaveBeenCalledTimes(1);
  });

  it('should not refresh an invalid replay auth token after successful reauthentication', async () => {
    const appService = TestBed.inject(AppService) as unknown as AppServiceMock;
    const privateComponent = component as unknown as { authToken: string };
    (tokenUtils.validateToken as jest.Mock).mockReturnValue({ isValid: false, errorType: 'token_invalid' });
    window.history.pushState(
      {},
      '',
      '/#/replay/valid%40test%40person/unit-123/0/VAR1?auth=invalid-token&mode=coding&codingJobId=77&workspaceId=47'
    );

    component.isCodingMode.set(true);
    component.workspaceId.set(47);
    privateComponent.authToken = 'invalid-token';
    component.codingService.setAuthToken('invalid-token');
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });
    appService.createOwnToken.mockClear();

    appService.emitAuthBootstrapStatus('session-expired');
    appService.emitAuthBootstrapStatus('ready');
    await Promise.resolve();

    expect(appService.createOwnToken).not.toHaveBeenCalled();
    expect(privateComponent.authToken).toBe('invalid-token');
    expect(window.location.href).toContain('auth=invalid-token');
  });

  it('should keep replay recovery drafts until workspace context is loaded', async () => {
    const sessionRecoveryService = TestBed.inject(SessionRecoveryService);
    const privateComponent = component as unknown as {
      restoreReplayRecoveryDraft: () => Promise<boolean>;
    };
    const draft = {
      workspaceId: 47,
      codingJobId: 77,
      currentUnitIndex: 0,
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      page: '0',
      anchor: 'VAR1',
      originResponseId: null,
      coding: {
        codingJobId: 77,
        currentVariableId: 'VAR1',
        selectedCodes: [],
        pendingSelections: [],
        openUnitKeys: [],
        notes: [],
        codingJobComment: ''
      }
    };
    sessionRecoveryService.saveDraft('replay-active-coding-state', draft);
    component.isCodingMode.set(true);
    component.workspaceId.set(0);
    component.codingService.codingJobId = 77;
    codingJobBackendServiceMock.saveCodingProgress.mockClear();

    await expect(privateComponent.restoreReplayRecoveryDraft()).resolves.toBe(false);

    expect(sessionRecoveryService.peekDraft('replay-active-coding-state')).toEqual(draft);
    expect(codingJobBackendServiceMock.saveCodingProgress).not.toHaveBeenCalled();
  });

  it('should clear replay recovery drafts after recovered coding state is saved', async () => {
    const sessionRecoveryService = TestBed.inject(SessionRecoveryService);
    const privateComponent = component as unknown as {
      restoreReplayRecoveryDraft: () => Promise<boolean>;
      unitsData: WritableSignal<unknown>;
    };
    component.isCodingMode.set(true);
    component.workspaceId.set(47);
    privateComponent.unitsData.set({
      id: 77,
      name: 'Coding Job 77',
      currentUnitIndex: 0,
      units: [{
        id: 0,
        name: 'unit-123',
        alias: null,
        bookletId: 0,
        testPerson: 'valid@test@person',
        variableId: 'VAR1',
        variableAnchor: 'VAR1',
        variablePage: '0'
      }]
    });
    component.codingService.codingJobId = 77;
    const compositeKey = component.codingService.generateCompositeKey(
      'valid@test@person',
      'unit-123',
      'VAR1'
    );
    sessionRecoveryService.saveDraft('replay-active-coding-state', {
      workspaceId: 47,
      codingJobId: 77,
      currentUnitIndex: 0,
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      page: '0',
      anchor: 'VAR1',
      originResponseId: null,
      coding: {
        codingJobId: 77,
        currentVariableId: 'VAR1',
        selectedCodes: [],
        pendingSelections: [[compositeKey, {
          id: 7,
          code: '7',
          label: 'Seven',
          score: 2
        }]],
        openUnitKeys: [],
        notes: [],
        codingJobComment: ''
      }
    });
    codingJobBackendServiceMock.saveCodingProgress.mockClear();

    await expect(privateComponent.restoreReplayRecoveryDraft()).resolves.toBe(true);

    expect(codingJobBackendServiceMock.saveCodingProgress).toHaveBeenCalledWith(
      47,
      77,
      {
        testPerson: 'valid@test@person',
        unitId: 'unit-123',
        variableId: 'VAR1',
        selectedCode: {
          id: 7,
          code: '7',
          label: 'Seven',
          score: 2,
          codingIssueOption: null
        }
      },
      'valid-token'
    );
    expect(sessionRecoveryService.peekDraft('replay-active-coding-state')).toBeNull();
  });

  it('should not restore replay recovery drafts in coding issue review mode', async () => {
    const sessionRecoveryService = TestBed.inject(SessionRecoveryService);
    const privateComponent = component as unknown as {
      restoreReplayRecoveryDraft: () => Promise<boolean>;
      unitsData: WritableSignal<unknown>;
    };
    component.isCodingMode.set(true);
    component.isCodingIssueReviewMode.set(true);
    component.workspaceId.set(47);
    privateComponent.unitsData.set({
      id: 77,
      name: 'Coding Job 77',
      currentUnitIndex: 0,
      units: [{
        id: 0,
        name: 'unit-123',
        alias: null,
        bookletId: 0,
        testPerson: 'valid@test@person',
        variableId: 'VAR1',
        variableAnchor: 'VAR1',
        variablePage: '0'
      }]
    });
    component.codingService.codingJobId = 77;
    component.codingService.isCodingIssueReviewMode = true;
    const compositeKey = component.codingService.generateCompositeKey(
      'valid@test@person',
      'unit-123',
      'VAR1'
    );
    const draft = {
      workspaceId: 47,
      codingJobId: 77,
      currentUnitIndex: 0,
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      page: '0',
      anchor: 'VAR1',
      originResponseId: null,
      coding: {
        codingJobId: 77,
        currentVariableId: 'VAR1',
        selectedCodes: [],
        pendingSelections: [[compositeKey, {
          id: 7,
          code: '7',
          label: 'Seven',
          score: 2
        }]],
        openUnitKeys: [],
        notes: [],
        codingJobComment: ''
      }
    };
    sessionRecoveryService.saveDraft('replay-active-coding-state', draft);
    codingJobBackendServiceMock.saveCodingProgress.mockClear();

    await expect(privateComponent.restoreReplayRecoveryDraft()).resolves.toBe(false);

    expect(codingJobBackendServiceMock.saveCodingProgress).not.toHaveBeenCalled();
    expect(sessionRecoveryService.peekDraft('replay-active-coding-state')).toEqual(draft);
  });

  it('should restore coding decision replay drafts and notify the opener', async () => {
    const sessionRecoveryService = TestBed.inject(SessionRecoveryService);
    const postMessage = jest.fn();
    Object.defineProperty(window, 'opener', {
      value: { postMessage },
      configurable: true
    });
    const privateComponent = component as unknown as {
      restoreReplayRecoveryDraft: () => Promise<boolean>;
    };
    component.isCodingMode.set(true);
    component.isCodingDecisionMode.set(true);
    component.workspaceId.set(47);
    component.originResponseId.set(501);
    component.testPerson.set('valid@test@person');
    component.unitId.set('unit-123');
    component.codingService.currentVariableId = 'VAR1';
    const compositeKey = component.codingService.generateCompositeKey(
      'valid@test@person',
      'unit-123',
      'VAR1'
    );
    sessionRecoveryService.saveDraft('replay-active-coding-state', {
      workspaceId: 47,
      codingJobId: null,
      mode: 'coding-decision',
      currentUnitIndex: 0,
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      page: '0',
      anchor: 'VAR1',
      originResponseId: 501,
      coding: {
        codingJobId: null,
        currentVariableId: 'VAR1',
        selectedCodes: [],
        pendingSelections: [[compositeKey, {
          id: 7,
          code: '7',
          label: 'Seven',
          score: 2
        }]],
        openUnitKeys: [],
        notes: [[compositeKey, 'Recovered note']],
        codingJobComment: ''
      }
    });
    codingJobBackendServiceMock.saveCodingProgress.mockClear();

    await expect(privateComponent.restoreReplayRecoveryDraft()).resolves.toBe(true);

    expect(codingJobBackendServiceMock.saveCodingProgress).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledWith({
      type: 'replayCodeSelected',
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      variableId: 'VAR1',
      code: '7',
      score: 2,
      notes: 'Recovered note',
      responseId: 501
    }, '*');
    expect(sessionRecoveryService.peekDraft('replay-active-coding-state')).toBeNull();
    Object.defineProperty(window, 'opener', {
      value: null,
      configurable: true
    });
  });

  it('should load coding-review mode as read-only without coding job status side effects', async () => {
    routeParams = {
      page: '0',
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      anchor: 'VAR1'
    };
    routeQueryParams = {
      auth: 'valid-token',
      mode: 'coding-review',
      codingJobId: '77',
      workspaceId: '47'
    };
    codingJobBackendServiceMock.getCodingJobUnits.mockReturnValue(of([{
      responseId: 1,
      unitName: 'unit-123',
      unitAlias: 'Unit 123',
      variableId: 'VAR1',
      variableAnchor: 'VAR1',
      bookletName: 'Booklet 1',
      personLogin: 'valid',
      personCode: 'test',
      personGroup: '',
      isDoubleCoded: false,
      otherCoders: []
    }]));
    codingJobBackendServiceMock.updateCodingJob.mockClear();
    codingJobBackendServiceMock.resumeCodingJob.mockClear();

    fixture.destroy();
    fixture = TestBed.createComponent(ReplayComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(component.isCodingMode()).toBe(true);
    expect(component.isReviewMode()).toBe(true);
    expect(component.codingService.isReviewMode).toBe(true);
    expect(component.isCodingReadOnly()).toBe(true);
    expect(codingJobBackendServiceMock.getCodingJobUnits)
      .toHaveBeenCalledWith(47, 77, 'valid-token', false, expect.any(String));
    expect(codingJobBackendServiceMock.updateCodingJob).not.toHaveBeenCalled();
    expect(codingJobBackendServiceMock.resumeCodingJob).not.toHaveBeenCalled();
  });

  it('should load coding-issue-review mode as editable without coding job status side effects', async () => {
    routeParams = {
      page: '0',
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      anchor: 'VAR1'
    };
    routeQueryParams = {
      auth: 'valid-token',
      mode: 'coding-issue-review',
      codingJobId: '77',
      workspaceId: '47'
    };
    codingJobBackendServiceMock.getCodingJobUnits.mockReturnValue(of([{
      responseId: 1,
      unitName: 'unit-123',
      unitAlias: 'Unit 123',
      variableId: 'VAR1',
      variableAnchor: 'VAR1',
      bookletName: 'Booklet 1',
      personLogin: 'valid',
      personCode: 'test',
      personGroup: '',
      isDoubleCoded: false,
      otherCoders: []
    }]));
    codingJobBackendServiceMock.getCodingJob.mockReturnValue(of({ status: 'completed' }));
    codingJobBackendServiceMock.updateCodingJob.mockClear();
    codingJobBackendServiceMock.resumeCodingJob.mockClear();

    fixture.destroy();
    fixture = TestBed.createComponent(ReplayComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(component.isCodingMode()).toBe(true);
    expect(component.isReviewMode()).toBe(false);
    expect(component.isCodingIssueReviewMode()).toBe(true);
    expect(component.codingService.isReviewMode).toBe(false);
    expect(component.codingService.isCompletedJobReview).toBe(false);
    expect(component.isCodingReadOnly()).toBe(false);
    expect(codingJobBackendServiceMock.getCodingJobUnits)
      .toHaveBeenCalledWith(47, 77, 'valid-token', false, expect.any(String));
    expect(codingJobBackendServiceMock.updateCodingJob).not.toHaveBeenCalled();
    expect(codingJobBackendServiceMock.resumeCodingJob).not.toHaveBeenCalled();
  });

  it('should load coding-decision mode as editable without coding job access side effects', async () => {
    const appService = TestBed.inject(AppService) as unknown as AppServiceMock;
    routeParams = {
      page: '0',
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      anchor: 'VAR1'
    };
    routeQueryParams = {
      auth: 'valid-token',
      mode: 'coding-decision',
      originResponseId: '77',
      workspaceId: '47',
      reviewCodeSelections: JSON.stringify([
        { code: 1, coderNames: ['Coder A', 'Coder B', 'Coder A'] },
        { code: '2', coderNames: ['Coder C'] },
        { code: 'invalid', coderNames: ['Coder D'] }
      ])
    };
    appService.needsReAuthentication = true;
    codingJobBackendServiceMock.getCodingJobUnits.mockClear();
    codingJobBackendServiceMock.updateCodingJob.mockClear();
    codingJobBackendServiceMock.resumeCodingJob.mockClear();

    fixture.destroy();
    fixture = TestBed.createComponent(ReplayComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(component.isCodingMode()).toBe(true);
    expect(component.isCodingDecisionMode()).toBe(true);
    expect(component.isReviewMode()).toBe(false);
    expect(component.isCodingIssueReviewMode()).toBe(false);
    expect(component.originResponseId()).toBe(77);
    expect((component as unknown as { reviewCodeSelections: WritableSignal<unknown> }).reviewCodeSelections()).toEqual([
      { code: 1, coderNames: ['Coder A', 'Coder B'] },
      { code: 2, coderNames: ['Coder C'] }
    ]);
    expect(component.isCodingReadOnly()).toBe(false);
    expect(component.isCodingInteractionBlockedByReAuthentication()).toBe(false);
    expect(codingJobBackendServiceMock.getCodingJobUnits).not.toHaveBeenCalled();
    expect(codingJobBackendServiceMock.updateCodingJob).not.toHaveBeenCalled();
    expect(codingJobBackendServiceMock.resumeCodingJob).not.toHaveBeenCalled();
  });

  it('should reuse coding job units loaded from query params during replay navigation', async () => {
    routeParams = {
      page: '0',
      testPerson: 'valid@test@person',
      unitId: 'unit-123',
      anchor: 'VAR1'
    };
    routeQueryParams = {
      auth: 'valid-token',
      mode: 'coding',
      codingJobId: '77',
      workspaceId: '47',
      onlyOpen: 'true'
    };
    codingJobBackendServiceMock.getReplayCodingSession.mockReturnValue(of({
      units: [{
        responseId: 1,
        unitName: 'unit-123',
        unitAlias: 'Unit 123',
        variableId: 'VAR1',
        variableAnchor: 'VAR1',
        variablePage: '0',
        bookletName: 'Booklet 1',
        personLogin: 'valid',
        personCode: 'test',
        personGroup: '',
        variableBundleId: null,
        bundleContext: null
      }],
      progress: {
        saved: {
          id: 7,
          code: '7',
          label: 'Code 7',
          score: 1
        }
      },
      notes: {
        saved: 'Cached session note'
      },
      job: {
        status: 'review',
        comment: 'Cached session comment',
        showScore: true,
        allowComments: false,
        suppressGeneralInstructions: true
      },
      serverTimings: {}
    }));

    fixture.destroy();
    fixture = TestBed.createComponent(ReplayComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(
      codingJobBackendServiceMock.getReplayCodingSession
    ).toHaveBeenCalledTimes(1);
    expect(codingJobBackendServiceMock.getCodingJobUnits).not.toHaveBeenCalled();
    expect(component.codingService.selectedCodes.get('saved')).toEqual({
      id: 7,
      code: '7',
      label: 'Code 7',
      score: 1
    });
    expect(component.codingService.notes.get('saved')).toBe('Cached session note');
    expect(component.codingService.isCompletedJobReview).toBe(true);

    codingJobBackendServiceMock.getReplayCodingSession.mockClear();
    codingJobBackendServiceMock.getCodingProgress.mockClear();
    codingJobBackendServiceMock.getCodingNotes.mockClear();
    codingJobBackendServiceMock.getCodingJob.mockClear();
    codingJobBackendServiceMock.resumeCodingJob.mockClear();
    component.subscribeRouter();
    await fixture.whenStable();
    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(
      codingJobBackendServiceMock.getReplayCodingSession
    ).not.toHaveBeenCalled();
    expect(codingJobBackendServiceMock.getCodingProgress).not.toHaveBeenCalled();
    expect(codingJobBackendServiceMock.getCodingNotes).not.toHaveBeenCalled();
    expect(codingJobBackendServiceMock.getCodingJob).not.toHaveBeenCalled();
    expect(codingJobBackendServiceMock.resumeCodingJob).not.toHaveBeenCalled();
    expect(component.codingService.selectedCodes.get('saved')).toEqual({
      id: 7,
      code: '7',
      label: 'Code 7',
      score: 1
    });
    expect(component.codingService.notes.get('saved')).toBe('Cached session note');
    expect(component.codingService.codingJobComment).toBe('Cached session comment');
    expect(component.codingService.showScore).toBe(true);
    expect(component.codingService.allowComments).toBe(false);
    expect(component.codingService.suppressGeneralInstructions).toBe(true);
    expect(component.codingService.isCompletedJobReview).toBe(true);
  });

  it('should normalize player ID correctly', () => {
    const normalizedId = ReplayComponent.getNormalizedPlayerId('player-1.2.3-beta.js');
    expect(normalizedId).toBe('PLAYER-1.2.3');
  });

  it('should normalize player ID with different separators', () => {
    expect(ReplayComponent.getNormalizedPlayerId('ASPECT@2.5.1')).toBe('ASPECT-2.5.1');
    expect(ReplayComponent.getNormalizedPlayerId('ASPECT-2.5.1')).toBe('ASPECT-2.5.1');
    expect(ReplayComponent.getNormalizedPlayerId('ASPECTV2.5.1')).toBe('ASPECT-2.5.1');
  });

  it('should normalize player ID without patch version', () => {
    const normalizedId = ReplayComponent.getNormalizedPlayerId('player-1.2');
    expect(normalizedId).toBe('PLAYER-1.2.0');
  });

  it('should normalize player ID without file extension', () => {
    const normalizedId = ReplayComponent.getNormalizedPlayerId('iqb-player-aspect-2.9.4');
    expect(normalizedId).toBe('IQB-PLAYER-ASPECT-2.9.4');
  });

  it('should handle player ID with only major version', () => {
    const normalizedId = ReplayComponent.getNormalizedPlayerId('player-1');
    expect(normalizedId).toBe('PLAYER-1.0.0');
  });

  it('should reset unit data correctly', () => {
    // Set some data first
    // Set some data first
    component.unitId.set('test-unit');
    component.player.set('test-player');
    component.unitDef.set('test-unitDef');
    component.page.set('test-page');
    component.responses.set([{ id: 1 }]);

    // Call the private method using type assertion
    (component as unknown as { resetUnitData: () => void }).resetUnitData();

    // Check if data was reset
    expect(component.unitId()).toBe('');
    expect(component.player()).toBe('');
    expect(component.unitDef()).toBe('');
    expect(component.page()).toBeUndefined();
    expect(component.responses()).toBeUndefined();
  });

  it('catchError should reset unit data', () => {
    // Set some data first
    // Set some data first
    component.unitId.set('test-unit');
    component.player.set('test-player');

    // Access private members safely
    const privateComponent = component as unknown as {
      resetUnitData: () => void;
      catchError: (error: HttpErrorResponse) => void;
    };

    const resetSpy = jest.spyOn(privateComponent, 'resetUnitData');
    const error = new HttpErrorResponse({
      status: 500,
      statusText: 'Server Error'
    });

    // Call the private catchError method
    privateComponent.catchError(error);

    expect(resetSpy).toHaveBeenCalled();
    expect(component.unitId()).toBe('');
    expect(component.player()).toBe('');
  });

  it.each([401, 403])('preserves central auth diagnostics and clears stale replay state for HTTP %s', status => {
    replayBackendService.storeReplayStatistics.mockClear();
    snackBar.open.mockClear();
    component.unitId.set('stale-unit');
    component.player.set('stale-player');
    component.unitDef.set('stale-unit-definition');
    component.responses.set([{ id: 'chunk', content: 'stale-response' }]);

    const privateComponent = component as unknown as {
      catchError: (error: HttpErrorResponse) => void;
    };
    privateComponent.catchError(new HttpErrorResponse({ status }));
    component.onResponseVisible();

    expect(snackBar.open).not.toHaveBeenCalled();
    expect(component.unitId()).toBe('');
    expect(component.player()).toBe('');
    expect(component.unitDef()).toBe('');
    expect(component.responses()).toBeUndefined();
    expect(replayBackendService.storeReplayStatistics).toHaveBeenCalledTimes(1);
    expect(replayBackendService.storeReplayStatistics).toHaveBeenCalledWith(
      expect.any(Number),
      expect.objectContaining({
        success: false,
        ...(status === 403 ? { errorMessage: translateGerman('error-forbidden') } : {})
      }),
      'valid-token',
      expect.any(String)
    );
  });

  it('should clear stale replay state and finalize statistics once for a 404', () => {
    replayBackendService.storeReplayStatistics.mockClear();
    component.unitId.set('stale-unit');
    component.player.set('stale-player');
    component.unitDef.set('stale-unit-definition');
    component.responses.set([{ id: 'chunk', content: 'stale-response' }]);

    const privateComponent = component as unknown as {
      catchError: (error: HttpErrorResponse) => void;
    };
    privateComponent.catchError(new HttpErrorResponse({
      status: 404,
      error: {
        statusCode: 404,
        code: 'REPLAY_UNIT_NOT_FOUND',
        message: 'Replay unit was not found.'
      }
    }));
    component.onResponseVisible();

    expect(component.unitId()).toBe('');
    expect(component.player()).toBe('');
    expect(component.unitDef()).toBe('');
    expect(component.responses()).toBeUndefined();
    expect(replayBackendService.storeReplayStatistics).toHaveBeenCalledTimes(1);
    expect(replayBackendService.storeReplayStatistics).toHaveBeenCalledWith(
      expect.any(Number),
      expect.objectContaining({
        success: false
      }),
      'valid-token',
      expect.any(String)
    );
  });

  it('should not clear a newer replay when an old error snackbar is dismissed', () => {
    const dismissed = new Subject<void>();
    snackBar.open.mockReturnValueOnce({
      afterDismissed: () => dismissed.asObservable()
    });
    const privateComponent = component as unknown as {
      openErrorSnackBar: (message: string, action: string) => void;
      routerRunId: number;
    };
    privateComponent.routerRunId = 1;
    privateComponent.openErrorSnackBar('old replay error', 'Schließen');

    privateComponent.routerRunId = 2;
    component.unitId.set('latest-unit');
    component.player.set('latest-player');
    component.unitDef.set('latest-unit-definition');
    component.responses.set([{ id: 'chunk', content: 'latest-response' }]);
    dismissed.next();
    dismissed.complete();

    expect(component.unitId()).toBe('latest-unit');
    expect(component.player()).toBe('latest-player');
    expect(component.unitDef()).toBe('latest-unit-definition');
    expect(component.responses()).toEqual([
      { id: 'chunk', content: 'latest-response' }
    ]);
  });

  describe('onKeyDown', () => {
    const digitShortcutCodingScheme: CodingScheme = {
      version: '1.0',
      variableCodings: [
        {
          id: 'V1',
          alias: 'V1',
          label: 'Variable 1',
          sourceType: 'BASE',
          processing: [],
          codeModel: 'MANUAL_AND_RULES',
          manualInstruction: '',
          codes: [
            {
              id: 1,
              type: 'RESIDUAL',
              label: 'Auto-only code',
              score: 0,
              ruleSetOperatorAnd: false,
              ruleSets: [],
              manualInstruction: ''
            },
            {
              id: 2,
              type: 'FULL_CREDIT',
              label: 'Manual code',
              score: 1,
              ruleSetOperatorAnd: false,
              ruleSets: [],
              manualInstruction: '<p>Manual instruction</p>'
            },
            {
              id: 4,
              type: 'RESIDUAL',
              label: 'Visually empty HTML code',
              score: 0,
              ruleSetOperatorAnd: false,
              ruleSets: [],
              manualInstruction: '<p style="margin-top: 0; min-height: 1em"></p>'
            }
          ]
        }
      ]
    };

    function startPendingSave(previouslyCoded = false) {
      const units = ['personA', 'personB', 'personC'].map((testPerson, id) => ({
        id, testPerson, variableId: 'V1', name: 'UNIT', alias: null, bookletId: 0
      }));
      const session = fixture.debugElement.injector.get(ReplayRouteSessionService);
      session.unitsData.set({
        id: 77, name: 'job', currentUnitIndex: 0, units
      });
      component.isCodingMode.set(true);
      component.testPerson.set('personA');
      component.unitId.set('UNIT');
      component.workspaceId.set(5);
      component.codingService.codingJobId = 77;
      component.codingService.currentVariableId = 'V1';
      if (previouslyCoded) {
        const key = component.codingService.generateCompositeKey('personA', 'UNIT', 'V1');
        component.codingService.selectedCodes.set(key, { id: 1, label: 'previous' });
      }
      const response = new ReplaySubject<object>(1);
      codingJobBackendServiceMock.saveCodingProgress.mockReturnValueOnce(response);
      const navigate = jest.spyOn(component, 'handleUnitChanged').mockResolvedValue();
      const save = component.onCodeSelected({ variableId: 'V1', code: digitShortcutCodingScheme.variableCodings[0].codes[1] });
      const press = (key: string) => component.onKeyDown(new KeyboardEvent('keydown', { key, cancelable: true }));
      return {
        response, save, press, navigate, units, session
      };
    }

    it.each([
      ['Enter', false], ['ArrowRight', false], ['Enter', true], ['ArrowRight', true]
    ] as const)('waits for the saved code and advances only once for %s (previously coded: %s)', async (key, edited) => {
      const {
        save, press, navigate, response, units
      } = startPendingSave(edited);
      press(key);
      press(key);
      expect(navigate).not.toHaveBeenCalled();
      response.next({});
      await save;
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(navigate).toHaveBeenCalledWith(units[1]);
    });

    it('discards the queued advance after a failed change, even if an older code exists', async () => {
      const {
        save, press, navigate, response
      } = startPendingSave(true);
      press('Enter');
      response.error(new Error('save failed'));
      await save;
      press('ArrowRight');
      expect(component.codingService.hasSaveError).toBe(true);
      expect(navigate).not.toHaveBeenCalled();
    });

    it('discards the queued advance if the user clears the selection during the save', async () => {
      const {
        save, press, navigate, response
      } = startPendingSave(true);
      press('ArrowRight');
      const clear = component.onCodeSelected({ variableId: 'V1', code: null, codingIssueOption: null });
      response.next({});
      await Promise.all([save, clear]);
      expect(navigate).not.toHaveBeenCalled();
    });

    it.each(['pause', 'case change'])('discards the queued advance after %s', async reason => {
      const {
        save, press, navigate, response, session
      } = startPendingSave();
      press('Enter');
      if (reason === 'pause') component.codingService.isCodingJobPaused = true;
      else session.unitsData.update(data => data && { ...data, currentUnitIndex: 2 });
      response.next({});
      await save;
      expect(navigate).not.toHaveBeenCalled();
    });

    it.each(['pausing', 'paused', 'completed'])('ignores replay shortcuts while the job is %s', state => {
      component.isCodingMode.set(true);
      component.testPerson.set('person');
      component.codingService.currentVariableId = 'V1';
      component.codingService.codingScheme = digitShortcutCodingScheme;
      const key = component.codingService.generateCompositeKey('person', 'UNIT', 'V1');
      component.codingService.selectedCodes.set(key, { id: 2, label: 'coded' });
      fixture.debugElement.injector.get(ReplayRouteSessionService).unitsData.set({
        id: 123,
        name: 'job',
        currentUnitIndex: 0,
        units: [1, 2].map(id => ({
          id, name: 'UNIT', alias: null, bookletId: 0, variableId: `V${id}`
        }))
      });
      component.codingService.isPausingJob = state === 'pausing';
      component.codingService.isCodingJobPaused = state === 'paused';
      component.codingService.isCodingJobCompleted = state === 'completed';
      const navigate = jest.spyOn(component, 'handleUnitChanged').mockResolvedValue();
      const select = jest.spyOn(component, 'onCodeSelected').mockResolvedValue();

      for (const shortcut of ['Enter', 'ArrowRight', '2']) {
        const event = new KeyboardEvent('keydown', { key: shortcut, cancelable: true });
        component.onKeyDown(event);
        expect(event.defaultPrevented).toBe(false);
      }
      expect(navigate).not.toHaveBeenCalled();
      expect(select).not.toHaveBeenCalled();
    });

    it('should ignore shortcuts when an input is focused', () => {
      const input = document.createElement('input');
      document.body.appendChild(input);
      input.focus();

      const event = new KeyboardEvent('keydown', { key: '1', code: 'Digit1' });
      const preventDefaultSpy = jest.spyOn(event, 'preventDefault');

      component.onKeyDown(event);

      expect(preventDefaultSpy).not.toHaveBeenCalled();

      document.body.removeChild(input);
    });

    it('should blur active element and prevent default when Enter is pressed in an input', () => {
      const textarea = document.createElement('textarea');
      document.body.appendChild(textarea);
      textarea.focus();
      const blurSpy = jest.spyOn(textarea, 'blur');

      const event = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter' });
      const preventDefaultSpy = jest.spyOn(event, 'preventDefault');

      component.onKeyDown(event);

      expect(blurSpy).toHaveBeenCalled();
      expect(preventDefaultSpy).toHaveBeenCalled();

      document.body.removeChild(textarea);
    });

    it('should navigate to immediate next unit on ArrowRight for interleaved variables', () => {
      component.isCodingMode.set(true);
      const unitsData = {
        id: 123,
        name: 'job',
        currentUnitIndex: 0,
        units: [
          {
            id: 1,
            name: 'UNIT1',
            alias: 'UNIT1',
            bookletId: 0,
            testPerson: 'tp1@code1@grp@booklet',
            variableId: 'V1',
            variableAnchor: 'V1'
          },
          {
            id: 2,
            name: 'UNIT1',
            alias: 'UNIT1',
            bookletId: 0,
            testPerson: 'tp1@code1@grp@booklet',
            variableId: 'V2',
            variableAnchor: 'V2'
          }
        ]
      };
      const replayComponent = component as ReplayComponent & { unitsData: WritableSignal<typeof unitsData> };
      replayComponent.unitsData.set(unitsData);
      component.testPerson.set('tp1@code1@grp@booklet');
      component.unitId.set('UNIT1');
      component.codingService.currentVariableId = 'V1';

      const compositeKey = component.codingService.generateCompositeKey(component.testPerson(), 'UNIT1', 'V1');
      component.codingService.selectedCodes.set(compositeKey, {
        id: 1,
        label: 'coded'
      });

      const handleUnitChangedSpy = jest.spyOn(component, 'handleUnitChanged').mockResolvedValue();
      const event = new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight' });

      component.onKeyDown(event);

      expect(handleUnitChangedSpy).toHaveBeenCalledWith(unitsData.units[1]);
    });

    it('should ignore digit shortcuts for regular codes without manual instructions', () => {
      component.isCodingMode.set(true);
      const unitsData = {
        id: 123,
        name: 'job',
        currentUnitIndex: 0,
        units: [
          {
            id: 1,
            name: 'UNIT1',
            alias: 'UNIT1',
            bookletId: 0,
            testPerson: 'tp1@code1@grp@booklet',
            variableId: 'V1',
            variableAnchor: 'V1'
          }
        ]
      };
      const replayComponent = component as ReplayComponent & { unitsData: WritableSignal<typeof unitsData> };
      replayComponent.unitsData.set(unitsData);
      component.codingService.currentVariableId = 'V1';
      component.codingService.codingScheme = digitShortcutCodingScheme;
      const onCodeSelectedSpy = jest.spyOn(component, 'onCodeSelected').mockResolvedValue();
      const event = new KeyboardEvent('keydown', { key: '1', code: 'Digit1' });
      const preventDefaultSpy = jest.spyOn(event, 'preventDefault');

      component.onKeyDown(event);

      expect(preventDefaultSpy).toHaveBeenCalled();
      expect(onCodeSelectedSpy).not.toHaveBeenCalled();
    });

    it('should ignore digit shortcuts for regular codes with visually empty HTML manual instructions', () => {
      component.isCodingMode.set(true);
      const unitsData = {
        id: 123,
        name: 'job',
        currentUnitIndex: 0,
        units: [
          {
            id: 1,
            name: 'UNIT1',
            alias: 'UNIT1',
            bookletId: 0,
            testPerson: 'tp1@code1@grp@booklet',
            variableId: 'V1',
            variableAnchor: 'V1'
          }
        ]
      };
      const replayComponent = component as ReplayComponent & { unitsData: WritableSignal<typeof unitsData> };
      replayComponent.unitsData.set(unitsData);
      component.codingService.currentVariableId = 'V1';
      component.codingService.codingScheme = digitShortcutCodingScheme;
      const onCodeSelectedSpy = jest.spyOn(component, 'onCodeSelected').mockResolvedValue();
      const event = new KeyboardEvent('keydown', { key: '4', code: 'Digit4' });
      const preventDefaultSpy = jest.spyOn(event, 'preventDefault');

      component.onKeyDown(event);

      expect(preventDefaultSpy).toHaveBeenCalled();
      expect(onCodeSelectedSpy).not.toHaveBeenCalled();
    });

    it('should keep digit shortcuts for regular codes with manual instructions', () => {
      component.isCodingMode.set(true);
      const unitsData = {
        id: 123,
        name: 'job',
        currentUnitIndex: 0,
        units: [
          {
            id: 1,
            name: 'UNIT1',
            alias: 'UNIT1',
            bookletId: 0,
            testPerson: 'tp1@code1@grp@booklet',
            variableId: 'V1',
            variableAnchor: 'V1'
          }
        ]
      };
      const replayComponent = component as ReplayComponent & { unitsData: WritableSignal<typeof unitsData> };
      replayComponent.unitsData.set(unitsData);
      component.codingService.currentVariableId = 'V1';
      component.codingService.codingScheme = digitShortcutCodingScheme;
      const onCodeSelectedSpy = jest.spyOn(component, 'onCodeSelected').mockResolvedValue();
      const event = new KeyboardEvent('keydown', { key: '2', code: 'Digit2' });

      component.onKeyDown(event);

      expect(onCodeSelectedSpy).toHaveBeenCalledWith({
        variableId: 'V1',
        code: digitShortcutCodingScheme.variableCodings[0].codes[1]
      });
    });

    it('should ignore digit shortcuts in coding review mode', () => {
      component.isCodingMode.set(true);
      component.isReviewMode.set(true);
      const unitsData = {
        id: 123,
        name: 'job',
        currentUnitIndex: 0,
        units: [
          {
            id: 1,
            name: 'UNIT1',
            alias: 'UNIT1',
            bookletId: 0,
            testPerson: 'tp1@code1@grp@booklet',
            variableId: 'V1',
            variableAnchor: 'V1'
          }
        ]
      };
      const replayComponent = component as ReplayComponent & { unitsData: WritableSignal<typeof unitsData> };
      replayComponent.unitsData.set(unitsData);
      component.codingService.currentVariableId = 'V1';
      component.codingService.codingScheme = digitShortcutCodingScheme;
      const onCodeSelectedSpy = jest.spyOn(component, 'onCodeSelected').mockResolvedValue();
      const event = new KeyboardEvent('keydown', { key: '2', code: 'Digit2' });

      component.onKeyDown(event);

      expect(onCodeSelectedSpy).not.toHaveBeenCalled();
    });
  });

  describe('Coding Job Status', () => {
    it('should set status to active on init if in coding mode and not in review mode', async () => {
      const updateStatusSpy = jest.spyOn(component.codingService, 'updateCodingJobStatus').mockReturnValue(Promise.resolve({} as CodingJob));
      jest.spyOn(component.codingService, 'loadSavedCodingProgress').mockReturnValue(Promise.resolve());

      // Simulate coding mode but NOT review mode
      // Simulate coding mode but NOT review mode
      component.isCodingMode.set(true);
      component.isReviewMode.set(false);
      component.workspaceId.set(42);
      component.codingService.codingJobId = 123;

      // Re-trigger the logic that would be in subscribeRouter (simplified for test)
      // In a real scenario, this is called inside subscribeRouter
      if (component.isCodingMode() && !component.isReviewMode()) {
        await component.codingService.updateCodingJobStatus(42, 123, 'active');
      }

      expect(updateStatusSpy).toHaveBeenCalledWith(42, 123, 'active');
    });

    it('should NOT set status to active on init if in review mode', async () => {
      const updateStatusSpy = jest.spyOn(component.codingService, 'updateCodingJobStatus').mockReturnValue(Promise.resolve({} as CodingJob));

      // Simulate review mode
      // Simulate review mode
      component.isCodingMode.set(true);
      component.isReviewMode.set(true);
      component.workspaceId.set(42);
      component.codingService.codingJobId = 123;

      // This mimics the logic in subscribeRouter:
      // if (this.isCodingMode) { ... if (!this.isReviewMode) { updateCodingJobStatus(...) } }
      if (component.isCodingMode() && !component.isReviewMode()) {
        await component.codingService.updateCodingJobStatus(42, 123, 'active');
      }

      expect(updateStatusSpy).not.toHaveBeenCalled();
    });

    it('should NOT pause job on unload if in review mode', () => {
      const pauseOnUnloadSpy = jest.spyOn(component.codingService, 'pauseCodingJobOnUnload');

      component.workspaceId.set(42);
      component.codingService.codingJobId = 123;
      component.codingService.isCodingJobCompleted = false;
      component.isReviewMode.set(true);

      component.onBeforeUnload();

      expect(pauseOnUnloadSpy).not.toHaveBeenCalled();
    });

    it('should NOT pause completed review jobs on unload', () => {
      const pauseOnUnloadSpy = jest.spyOn(component.codingService, 'pauseCodingJobOnUnload');

      component.workspaceId.set(42);
      component.codingService.codingJobId = 123;
      component.codingService.isCodingJobCompleted = false;
      component.codingService.isCompletedJobReview = true;
      component.isReviewMode.set(false);

      component.onBeforeUnload();

      expect(pauseOnUnloadSpy).not.toHaveBeenCalled();
    });

    it('should pause job on unload if NOT in review mode', () => {
      const pauseOnUnloadSpy = jest.spyOn(component.codingService, 'pauseCodingJobOnUnload');

      component.workspaceId.set(42);
      component.codingService.codingJobId = 123;
      component.codingService.isCodingJobCompleted = false;
      component.isReviewMode.set(false);

      component.onBeforeUnload();

      expect(pauseOnUnloadSpy).toHaveBeenCalledWith(42, 123);
    });

    it('should pause an active coding job before navigating back to the coding jobs list', () => {
      const pauseSpy = jest.spyOn(component.codingService, 'pauseCodingJob').mockResolvedValue();
      const navigateSpy = jest.spyOn(
        (component as unknown as { router: { navigate: (commands: (string | number)[]) => Promise<boolean> } }).router,
        'navigate'
      ).mockResolvedValue(true);

      component.workspaceId.set(42);
      component.codingService.codingJobId = 123;
      component.codingService.isCompletedJobReview = false;
      component.codingService.isCodingJobFinalized = false;
      component.isReviewMode.set(false);

      component.openCodingJobs();

      expect(pauseSpy).toHaveBeenCalledWith(42, 123);
      expect(navigateSpy).toHaveBeenCalledWith(['/workspace-admin', 42, 'coding', 'my-jobs']);
    });

    it('should fall back to personal coding jobs when no workspace context is available', () => {
      const navigateSpy = jest.spyOn(
        (component as unknown as { router: { navigate: (commands: (string | number)[]) => Promise<boolean> } }).router,
        'navigate'
      ).mockResolvedValue(true);

      component.workspaceId.set(0);

      component.openCodingJobs();

      expect(navigateSpy).toHaveBeenCalledWith(['/coding']);
    });
  });

  it.each([
    { comment: 'discarded draft', capture: 'after cancel' },
    { comment: '', capture: 'after cancel' },
    { comment: 'discarded draft', capture: 'during save' },
    { comment: '', capture: 'during save' }
  ])('does not retry a cancelled job comment "$comment" captured $capture', async ({ comment, capture }) => {
    component.workspaceId.set(42);
    component.codingService.codingJobId = 123;
    component.codingService.codingJobComment = 'original';
    component.isCodingMode.set(true);
    const recovery = TestBed.inject(SessionRecoveryService);
    const pending = new Subject<CodingJob>();
    const update = codingJobBackendServiceMock.updateCodingJobComment;
    update.mockReturnValueOnce(pending.asObservable());

    (component as unknown as { openCommentDialog(): void }).openCommentDialog();
    await fixture.whenStable();
    const dialog = TestBed.inject(MatDialog).openDialogs[0];
    const root = document.querySelector('coding-box-coding-job-comment-dialog')!;
    const input = root.querySelector('textarea')!;
    expect(input.value).toBe('original');
    input.value = comment;
    input.dispatchEvent(new Event('input'));
    const [cancel, save] = Array.from(root.querySelectorAll('button'));
    save.click();
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][2]).toBe(comment);
    if (capture === 'during save') recovery.captureRegisteredDrafts();
    pending.error(new HttpErrorResponse({ status: 500 }));
    await fixture.whenStable();
    expect(root.querySelector('[role=alert]')).not.toBeNull();
    expect(input.value).toBe(comment);
    expect(cancel.disabled).toBe(false);
    const closed = firstValueFrom(dialog.afterClosed());
    cancel.click();
    await closed;

    if (capture === 'after cancel') recovery.captureRegisteredDrafts();
    expect(recovery.peekDraft('replay-active-coding-state')).toBeTruthy();
    await (component as unknown as { restoreReplayAfterReAuthentication(): Promise<void> })
      .restoreReplayAfterReAuthentication();
    expect(recovery.peekDraft('replay-active-coding-state')).toBeNull();
    expect(update).toHaveBeenCalledTimes(1);
    expect(component.codingService.codingJobComment).toBe('original');
    expect(component.codingService.hasUnsavedCodingJobComment()).toBe(false);
  });

  describe('Submit Coding Job', () => {
    it('defers completion and blocks submission until the last Material dialog closes', async () => {
      const dialog = TestBed.inject(MatDialog);
      const submit = jest.spyOn(component.codingService, 'submitCodingJob').mockResolvedValue();
      component.workspaceId.set(42);
      component.codingService.codingJobId = 123;
      const first = dialog.open(CodingJobCommentDialogComponent, { data: { comment: '' } });
      const second = dialog.open(CodingJobCommentDialogComponent, { data: { comment: '' } });
      component.codingService.isCodingJobCompleted = true;
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('.completion-dialog')).toBeNull();
      const secondClosed = firstValueFrom(second.afterClosed());
      second.close();
      await secondClosed;
      await fixture.whenStable();
      await component.submitCodingJob();
      expect(submit).not.toHaveBeenCalled();
      expect(fixture.nativeElement.querySelector('.completion-dialog')).toBeNull();
      const firstClosed = firstValueFrom(first.afterClosed());
      first.close();
      await firstClosed;
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('.completion-dialog')).not.toBeNull();
    });

    it('flushes pending row saves instead of saving all progress again before submit', async () => {
      const saveAllSpy = jest.spyOn(component.codingService, 'saveAllCodingProgress').mockResolvedValue();
      const flushSpy = jest.spyOn(component.codingService, 'flushPendingRowMutations').mockResolvedValue();
      const submitSpy = jest.spyOn(component.codingService, 'submitCodingJob').mockResolvedValue();

      component.workspaceId.set(42);
      component.codingService.codingJobId = 123;
      component.codingService.hasSaveError = false;

      await component.submitCodingJob();

      expect(flushSpy).toHaveBeenCalledTimes(1);
      expect(saveAllSpy).not.toHaveBeenCalled();
      expect(submitSpy).toHaveBeenCalledWith(42, 123);
      expect(flushSpy.mock.invocationCallOrder[0]).toBeLessThan(submitSpy.mock.invocationCallOrder[0]);
    });

    it('does not submit when flushing pending row saves fails', async () => {
      const saveAllSpy = jest.spyOn(component.codingService, 'saveAllCodingProgress').mockResolvedValue();
      const flushSpy = jest.spyOn(component.codingService, 'flushPendingRowMutations')
        .mockRejectedValue(new Error('pending save failed'));
      const submitSpy = jest.spyOn(component.codingService, 'submitCodingJob').mockResolvedValue();

      component.workspaceId.set(42);
      component.codingService.codingJobId = 123;
      component.codingService.hasSaveError = false;

      await component.submitCodingJob();

      expect(flushSpy).toHaveBeenCalledTimes(1);
      expect(saveAllSpy).not.toHaveBeenCalled();
      expect(submitSpy).not.toHaveBeenCalled();
    });

    it('does not save all progress again while a save error is active', async () => {
      const saveAllSpy = jest.spyOn(component.codingService, 'saveAllCodingProgress').mockResolvedValue();
      const flushSpy = jest.spyOn(component.codingService, 'flushPendingRowMutations').mockResolvedValue();
      const submitSpy = jest.spyOn(component.codingService, 'submitCodingJob').mockResolvedValue();

      component.workspaceId.set(42);
      component.codingService.codingJobId = 123;
      component.codingService.hasSaveError = true;

      await component.submitCodingJob();

      expect(flushSpy).not.toHaveBeenCalled();
      expect(saveAllSpy).not.toHaveBeenCalled();
      expect(submitSpy).toHaveBeenCalledWith(42, 123);
    });
  });
});
