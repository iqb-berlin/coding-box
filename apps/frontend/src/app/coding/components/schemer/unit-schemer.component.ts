import { TranslateModule } from '@ngx-translate/core';
import {
  AfterViewInit, Component, ElementRef, OnDestroy, signal, input, output, viewChild, linkedSignal, ChangeDetectionStrategy, inject
} from '@angular/core';

import { Subject, takeUntil } from 'rxjs';
import { isDerivedVariables } from '../../../../../../../api-dto/files/replay-variables';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import { UnitScheme } from './unit-scheme.interface';
import { SchemerConfig } from './schemer-config.interface';
import {
  VosReadyNotification, VosSchemeChangedNotification, VosReadNotification,
  VosStartCommand
} from './message-types.interface';
import { PostMessageService } from '../../../core/services/post-message.service';
import { schemerChangeTime, toSchemerVariable, usesSchemerApi4 } from './schemer-protocol';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-unit-schemer',
  templateUrl: './unit-schemer.component.html',
  styleUrls: ['./unit-schemer.component.scss'],
  standalone: true,
  imports: [TranslateModule]
})
export class StandaloneUnitSchemerComponent implements AfterViewInit, OnDestroy {
  private postMessageService = inject(PostMessageService);

  readonly hostingIframe = viewChild.required<ElementRef>('hostingIframe');
  readonly schemerId = input('');
  readonly schemerHtml = input('');
  readonly unitScheme = input<UnitScheme>({
    scheme: '',
    schemeType: ''
  });

  private readonly currentUnitScheme = linkedSignal(() => this.unitScheme());

  readonly schemerConfig = input<SchemerConfig>({
    definitionReportPolicy: 'eager',
    role: 'editor'
  });

  readonly schemeChanged = output<UnitScheme>();
  readonly schemerError = output<string>();
  readonly ready = output<void>();
  readonly readNotification = output<VosReadNotification>();

  private iFrameElement: HTMLIFrameElement | undefined;
  private readonly translate = injectUiTranslator();
  private sessionId = '';
  private api4 = false;
  private lastChange = -Infinity;
  private destroy$ = new Subject<void>();
  private messageTimeout?: ReturnType<typeof setTimeout>;
  readonly message = signal('');
  protected readonly protocolError = signal('');

  ngAfterViewInit(): void {
    this.iFrameElement = this.hostingIframe().nativeElement;

    this.subscribeToSchemerMessages();

    const schemerHtml = this.schemerHtml();
    const schemerId = this.schemerId();
    if (schemerHtml) {
      this.setupSchemerIFrame(schemerHtml);
    } else if (schemerId) {
      this.schemerError.emit(`Schemer HTML content not provided for ID: ${schemerId}`);
    } else {
      this.schemerError.emit('Neither schemer ID nor HTML content provided');
    }
  }

  private subscribeToSchemerMessages(): void {
    this.postMessageService.getMessages<VosReadyNotification>('vosReadyNotification')
      .pipe(takeUntil(this.destroy$))
      .subscribe(event => {
        if (event.source && event.source === this.iFrameElement?.contentWindow) {
          this.protocolError.set('');
          this.api4 = usesSchemerApi4(event.message.metadata);
          this.lastChange = -Infinity;
          this.sessionId = this.postMessageService.generateSessionId();
          if (this.sendUnitScheme()) this.ready.emit();
        }
      });

    this.postMessageService.getMessages<VosSchemeChangedNotification>('vosSchemeChangedNotification')
      .pipe(takeUntil(this.destroy$))
      .subscribe(event => {
        if (this.sessionId && event.source === this.iFrameElement?.contentWindow && event.message.sessionId === this.sessionId) {
          if (event.message.codingScheme && this.acceptsChange(event.message)) {
            const updatedScheme: UnitScheme = {
              scheme: event.message.codingScheme,
              ...(isDerivedVariables(event.message.derivedVariables) ?
                { derivedVariables: event.message.derivedVariables } : {}),
              schemeType: event.message.codingSchemeType || this.currentUnitScheme().schemeType,
              variables: this.currentUnitScheme().variables
            };
            this.currentUnitScheme.set(updatedScheme);
            this.schemeChanged.emit(event.message.codingSchemeType ?
              { ...updatedScheme, reportedSchemeType: event.message.codingSchemeType } : updatedScheme);
          }
        }
      });

    this.postMessageService.getMessages<VosReadNotification>('vosReadNotification')
      .pipe(takeUntil(this.destroy$))
      .subscribe(event => {
        if (this.sessionId && event.source === this.iFrameElement?.contentWindow && event.message.sessionId === this.sessionId) {
          this.readNotification.emit(event.message);

          // Optionally display a message in the component
          if (event.message.message) {
            this.message.set(event.message.message);
            clearTimeout(this.messageTimeout);
            // Clear the message after a few seconds
            this.messageTimeout = setTimeout(() => {
              this.message.set('');
              this.messageTimeout = undefined;
            }, 3000);
          }
        }
      });
  }

  private acceptsChange(change: VosSchemeChangedNotification): boolean {
    if (typeof change.codingScheme !== 'string' ||
      (change.codingSchemeType !== undefined && typeof change.codingSchemeType !== 'string')) return false;
    if (!this.api4) return true;
    const time = schemerChangeTime(change.timeStamp);
    if (!Number.isFinite(time)) {
      this.protocolError.set(this.translate('ui-text.unit-schemer.invalid-time'));
      return false;
    }
    if (time < this.lastChange) return false;
    this.protocolError.set('');
    this.lastChange = time;
    return true;
  }

  sendUnitScheme(): boolean {
    if (!this.iFrameElement?.contentWindow || !this.sessionId) return false;
    const { scheme, schemeType, variables = [] } = this.currentUnitScheme();
    const start = {
      type: 'vosStartCommand' as const,
      sessionId: this.sessionId,
      codingScheme: scheme,
      codingSchemeType: schemeType
    };
    let message: VosStartCommand;
    if (this.api4) {
      const converted = variables.map(toSchemerVariable);
      if (!converted.every(variable => variable !== null)) {
        this.sessionId = '';
        this.protocolError.set(this.translate('ui-text.unit-schemer.invalid-variables'));
        this.schemerError.emit(this.protocolError());
        return false;
      }
      message = { ...start, variables: converted };
    } else {
      message = { ...start, variables, schemerConfig: this.schemerConfig() };
    }
    return this.postMessageService.sendMessageToIframe(message, this.iFrameElement);
  }

  private setupSchemerIFrame(schemerHtml: string): void {
    if (this.iFrameElement && this.iFrameElement.parentElement) {
      this.iFrameElement.srcdoc = schemerHtml;
    }
  }

  ngOnDestroy(): void {
    clearTimeout(this.messageTimeout);
    this.destroy$.next();
    this.destroy$.complete();
  }
}
