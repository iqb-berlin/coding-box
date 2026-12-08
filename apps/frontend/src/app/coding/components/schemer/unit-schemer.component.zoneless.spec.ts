import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { Subject } from 'rxjs';
import { GermanTranslationsTestingModule } from '../../../../testing/german-translations';
import type { VosMessage as SchemerMessage, VosSchemeChangedNotification } from './message-types.interface';
import { StandaloneUnitSchemerComponent } from './unit-schemer.component';
import { PostMessageEvent, PostMessageService } from '../../../core/services/post-message.service';

describe('Embedded Schemer feedback without Zone.js', () => {
  let fixture: ComponentFixture<StandaloneUnitSchemerComponent>;
  let ready$: Subject<PostMessageEvent<SchemerMessage>>;
  let read$: Subject<PostMessageEvent<SchemerMessage>>;
  let changes$: Subject<PostMessageEvent<VosSchemeChangedNotification>>;
  let clearFeedback: (() => void) | undefined;
  let timeoutSpy: jest.SpyInstance;

  beforeEach(async () => {
    clearFeedback = undefined;
    ready$ = new Subject();
    read$ = new Subject();
    changes$ = new Subject<PostMessageEvent<VosSchemeChangedNotification>>();
    const originalSetTimeout = globalThis.setTimeout;
    timeoutSpy = jest.spyOn(globalThis, 'setTimeout').mockImplementation((handler, timeout, ...args) => {
      if (timeout === 3000 && typeof handler === 'function') {
        clearFeedback = handler as () => void;
        return 0 as unknown as ReturnType<typeof setTimeout>;
      }
      return originalSetTimeout(handler, timeout, ...args);
    });
    await TestBed.configureTestingModule({
      imports: [GermanTranslationsTestingModule, StandaloneUnitSchemerComponent],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: PostMessageService,
          useValue: {
            getMessages: (type: string) => {
              if (type === 'vosReadyNotification') return ready$;
              if (type === 'vosReadNotification') return read$;
              return changes$;
            },
            generateSessionId: () => 'schemer-session',
            sendMessageToIframe: jest.fn().mockReturnValue(true)
          }
        }
      ]
    }).compileComponents();
    fixture = TestBed.createComponent(StandaloneUnitSchemerComponent);
    fixture.componentRef.setInput('schemerHtml', '<html><body>Example Schemer</body></html>');
    fixture.autoDetectChanges();
    await fixture.whenStable();
    const source = fixture.nativeElement.querySelector('iframe').contentWindow;
    ready$.next({ source, origin: '', message: { type: 'vosReadyNotification' } });
  });

  afterEach(() => {
    fixture.destroy();
    timeoutSpy.mockRestore();
  });

  function reportReadFeedback(): void {
    const source = fixture.nativeElement.querySelector('iframe').contentWindow;
    read$.next({
      source,
      origin: '',
      message: {
        type: 'vosReadNotification',
        sessionId: 'schemer-session',
        message: 'Schema konnte nicht vollständig gelesen werden'
      }
    });
  }

  it('ignores reports from another iframe or an expired session', () => {
    const changed = jest.fn();
    fixture.componentInstance.schemeChanged.subscribe(changed);
    const source = fixture.nativeElement.querySelector('iframe').contentWindow;
    const message: VosSchemeChangedNotification = {
      type: 'vosSchemeChangedNotification', sessionId: 'schemer-session', codingScheme: 'edited', derivedVariables: []
    };
    changes$.next({ source: window, origin: '', message });
    changes$.next({ source, origin: '', message: { ...message, sessionId: 'expired' } });
    expect(changed).not.toHaveBeenCalled();
  });

  it('keeps reported changes local, preserves variables and accepts a replacement input', async () => {
    const variables: never[] = [];
    const original = Object.freeze({ scheme: 'original', schemeType: 'type', variables });
    fixture.componentRef.setInput('unitScheme', original);
    const changed = jest.fn();
    fixture.componentInstance.schemeChanged.subscribe(changed);
    await fixture.whenStable();
    const source = fixture.nativeElement.querySelector('iframe').contentWindow;
    changes$.next({
      source,
      origin: '',
      message: {
        type: 'vosSchemeChangedNotification',
        sessionId: 'schemer-session',
        codingScheme: 'edited',
        derivedVariables: [{ id: 'sum', basedOn: ['a'] }]
      }
    });
    const sender = TestBed.inject(PostMessageService).sendMessageToIframe as jest.Mock;
    fixture.componentInstance.sendUnitScheme();
    expect(fixture.componentInstance.unitScheme()).toBe(original);
    expect(original.scheme).toBe('original');
    expect(changed).toHaveBeenCalledWith({
      scheme: 'edited', schemeType: 'type', variables, derivedVariables: [{ id: 'sum', basedOn: ['a'] }]
    });
    expect(sender).toHaveBeenLastCalledWith(expect.objectContaining({ codingScheme: 'edited', variables }), expect.anything());

    changes$.next({
      source,
      origin: '',
      message: {
        type: 'vosSchemeChangedNotification', sessionId: 'schemer-session', codingScheme: 'legacy edit', codingSchemeType: 'iqb@1.2'
      }
    });
    expect(changed).toHaveBeenLastCalledWith({
      scheme: 'legacy edit', schemeType: 'iqb@1.2', reportedSchemeType: 'iqb@1.2', variables
    });

    fixture.componentRef.setInput('unitScheme', { scheme: 'replacement', schemeType: 'new-type' });
    await fixture.whenStable();
    fixture.componentInstance.sendUnitScheme();
    expect(sender).toHaveBeenLastCalledWith(expect.objectContaining({ codingScheme: 'replacement', codingSchemeType: 'new-type' }), expect.anything());
  });

  function announce(metadata: string | Record<string, unknown>): void {
    const source = fixture.nativeElement.querySelector('iframe').contentWindow;
    ready$.next({ source, origin: '', message: { type: 'vosReadyNotification', metadata } });
  }

  it('projects only API 4 fields and keeps the original variables for older modules', () => {
    const variables = [{
      id: 'a',
      alias: 'A',
      type: 'no-value',
      format: 'math-ml',
      page: '2',
      visualAnchor: 'old',
      values: [{ value: false }, { value: 0, label: 'zero' }],
      multiple: false,
      nullable: true,
      valuesComplete: false,
      valuePositionLabels: ['first']
    }, { id: 'b', type: 'STRING', format: 'CHEM_MOLECULE' }, { id: 'c', type: 'integer', values: ['1', '2'] }];
    fixture.componentRef.setInput('unitScheme', { scheme: '{}', schemeType: 'iqb@3.5', variables });
    const sender = TestBed.inject(PostMessageService).sendMessageToIframe;
    announce(JSON.stringify({ version: '2.10.0-dev.0', metadataVersion: '3.1', specVersion: '4.0' }));
    expect(sender).toHaveBeenLastCalledWith({
      type: 'vosStartCommand',
      sessionId: 'schemer-session',
      codingScheme: '{}',
      codingSchemeType: 'iqb@3.5',
      variables: [{
        id: 'a',
        alias: 'A',
        type: 'NO_VALUE',
        format: 'MATH_ML',
        multiple: false,
        nullable: true,
        values: variables[0].values,
        valuesComplete: false,
        valuePositionLabels: ['first']
      }, { id: 'b', type: 'STRING', format: 'CHEM_MOLECULE' },
      { id: 'c', type: 'INTEGER', values: [{ value: '1' }, { value: '2' }] }]
    }, expect.anything());
    for (const metadata of ['{', { specVersion: '3.3', version: '4.0' }]) {
      announce(metadata);
      expect(sender).toHaveBeenLastCalledWith(expect.objectContaining({
        schemerConfig: { definitionReportPolicy: 'eager', role: 'editor' }, variables
      }), expect.anything());
    }
    expect(variables[0]).toMatchObject({ type: 'no-value', format: 'math-ml', page: '2' });
  });

  it('rejects an invalid API 4 variable list without starting a partial session', () => {
    fixture.componentRef.setInput('unitScheme', { scheme: '{}', schemeType: '', variables: [{ type: 'string' }] });
    const error = jest.fn();
    fixture.componentInstance.schemerError.subscribe(error);
    announce({ specVersion: '4.0' });
    expect(error).toHaveBeenCalled();
    expect(TestBed.inject(PostMessageService).sendMessageToIframe).toHaveBeenCalledTimes(1);
  });

  it('orders API 4 edits per session, ignoring invalid, unrelated and stale notifications', () => {
    const derivedVariables = [{ id: 'sum', basedOn: ['a'] }];
    const changed = jest.fn();
    fixture.componentInstance.schemeChanged.subscribe(changed);
    const source = fixture.nativeElement.querySelector('iframe').contentWindow;
    const send = (timeStamp?: string, sessionId = 'schemer-session', sender = source, codingScheme = '{}') => changes$.next({
      source: sender,
      origin: '',
      message: {
        type: 'vosSchemeChangedNotification', sessionId, timeStamp, codingScheme, codingSchemeType: 'iqb@3.5', derivedVariables
      }
    });
    announce({ specVersion: '4.0.0' });
    send();
    send('yesterday');
    send('2027-02-30T00:00:00Z');
    send('2026-12-07');
    send('2026-12-08T12:00:00Z', 'other');
    send('2026-12-08T12:00:00Z', 'schemer-session', window);
    send('2026-12-08T12:00:00Z', 'schemer-session', source, '');
    expect(changed).not.toHaveBeenCalled();
    send('2026-12-07T12:00:00Z');
    send('2026-12-07T12:30:00+01:00');
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ reportedSchemeType: 'iqb@3.5', derivedVariables }));
    send('2026-12-07T12:00:00Z', 'schemer-session', source, 'same millisecond');
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ scheme: 'same millisecond' }));
    announce({ specVersion: '4.0' });
    send('2026-12-06T12:00:00Z');
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it('unsubscribes from Schemer changes when the hosting view is destroyed', () => {
    expect(changes$.observed).toBe(true);
    fixture.destroy();
    expect(changes$.observed).toBe(false);
    expect(ready$.observed).toBe(false);
    expect(read$.observed).toBe(false);
  });

  it('renders the read notification without an unrelated Angular event', async () => {
    reportReadFeedback();
    await fixture.whenStable();
    expect(fixture.componentInstance.message()).toBe('Schema konnte nicht vollständig gelesen werden');
    expect(fixture.nativeElement.querySelector('.message')?.textContent)
      .toContain('Schema konnte nicht vollständig gelesen werden');
  });

  it('removes feedback after its scheduled clear without another Angular event', async () => {
    reportReadFeedback();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.message')).not.toBeNull();
    expect(clearFeedback).toBeDefined();
    clearFeedback!();
    await fixture.whenStable();
    expect(fixture.componentInstance.message()).toBe('');
    expect(fixture.nativeElement.querySelector('.message')).toBeNull();
  });
});
