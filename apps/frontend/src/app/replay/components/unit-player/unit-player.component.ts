import {
  AfterViewInit, Component, ElementRef, OnChanges, OnDestroy, SimpleChange, SimpleChanges, inject, input, output, viewChild, ChangeDetectionStrategy
} from '@angular/core';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatButtonModule } from '@angular/material/button';
import { ReactiveFormsModule } from '@angular/forms';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import {
  combineLatest, debounceTime, fromEvent, Observable, ReplaySubject, Subject, Subscription, takeUntil
} from 'rxjs';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AppService } from '../../../core/services/app.service';
import { FileService } from '../../../shared/services/file/file.service';
import type { ReplayUnitResponse } from '../../services/replay-backend.service';
import { SpinnerComponent } from '../spinner/spinner.component';
import { PageData } from '../../models/page-data.model';
import { getPlayerApiVersion, getReplayDisplayConfig, ReplayStateNotification } from '../../utils/replay-player-protocol';
import { normalizeMathTextReplayDataParts } from '../../utils/replay-data-parts-normalization';
import {
  PreparedReplayUnitDefinition,
  prepareEmbeddedReplayAssets,
  releaseEmbeddedReplayAssets
} from '../../utils/embedded-replay-assets';

export type Progress = 'none' | 'some' | 'complete';

const UNIT_START_FALLBACK_TIMEOUT_MS = 10_000;
const ASSET_RUNTIME_ERROR_CODES = new Set([
  'audio-timeout',
  'image-not-loading',
  'media-duration-error'
]);

// Iframe elements belong to a different window, so instanceof Element is unreliable here.
function isPlayerControl(target: EventTarget): boolean {
  const element = target as HTMLElement;
  return element.isContentEditable || element.matches?.(
    'input, textarea, select, button, a[href], summary, audio[controls], video[controls], ' +
    '[contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="searchbox"], ' +
    '[role="combobox"], [role="spinbutton"], [role="slider"], [role="button"], [role="listbox"], ' +
    '[role="checkbox"], [role="radio"], [role="switch"], [role="menu"], [role="tablist"]'
  );
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-unit-player',
  imports: [MatFormFieldModule, MatInputModule, MatButtonModule, ReactiveFormsModule,
    TranslateModule, SpinnerComponent],
  templateUrl: './unit-player.component.html',
  styleUrl: './unit-player.component.scss'
})
export class UnitPlayerComponent implements AfterViewInit, OnChanges, OnDestroy {
  private appService = inject(AppService);
  private snackBar = inject(MatSnackBar);
  private translateService = inject(TranslateService);
  private fileService = inject(FileService);

  readonly unitDef = input<string>();
  readonly unitPlayer = input<string>();
  readonly unitResponses = input<Partial<ReplayUnitResponse>>();
  readonly pageId = input<string>();
  readonly printMode = input<boolean>(false);
  readonly iFrameHeight = input<number>();
  readonly invalidPage = output<'notInList' | 'notCurrent' | null>();
  readonly playerReady = output<void>();
  readonly responseVisible = output<void>();
  // Track the last emitted page error to prevent flickering
  private lastPageError: 'notInList' | 'notCurrent' | null = null;
  private hasEmittedResponseVisible = false;
  readonly hostingIframe = viewChild<ElementRef<HTMLIFrameElement>>('hostingIframe');
  private validPages = new ReplaySubject<{ pages: string[], current: string }>(1);
  private iFrameElement: HTMLIFrameElement | undefined;
  postMessageTarget: Window | undefined;
  private ngUnsubscribe = new Subject<void>();
  private validPagesSubscription: Subscription | null = null;
  private iframeLoadSubscription: Subscription | null = null;
  private iframeAssetErrorSubscription: Subscription | null = null;
  private keyDownSubscription: Subscription | null = null;
  private iframeHeightTimeout: ReturnType<typeof setTimeout> | null = null;
  private unitStartFallbackTimeout: ReturnType<typeof setTimeout> | null = null;
  playerApiVersion = 3;
  private sessionId = '';
  private lastStateTimestamp = -Infinity;
  pageList: PageData[] = [];
  presentationProgress: Progress = 'none';
  responseProgress: Progress = 'none';
  hasFocus: boolean = false;
  responses!: Response[] | null;
  count: number = 0;
  dataParts!: { [key: string]: string };
  protected isLoaded: Subject<boolean> = new Subject<boolean>();
  private currentPageId = '';
  private preparedUnitDefinition: PreparedReplayUnitDefinition | undefined;
  private originalUnitDefinition = '';
  private useOriginalUnitDefinition = false;
  private originalUnitDefinitionFallbackAttempted = false;

  ngOnChanges(changes: SimpleChanges): void {
    const unitDef = 'unitDef';
    const unitPlayer = 'unitPlayer';
    const unitResponses = 'unitResponses';
    const pageId = 'pageId';
    const unitDefChange = changes[unitDef];
    const unitPlayerChange = changes[unitPlayer];
    const unitResponsesChange = changes[unitResponses];
    const pageIdChange = changes[pageId];

    if (unitDefChange?.previousValue && !unitDefChange.currentValue) {
      this.currentPageId = '';
      this.resetUnitDefinitionFallback();
      this.releasePreparedUnitDefinition();
      this.resetIframeContent();
      return;
    }

    if (unitDefChange?.currentValue && unitDefChange.previousValue !== unitDefChange.currentValue) {
      this.hasEmittedResponseVisible = false;
      this.currentPageId = '';
      this.handleUnitDefChange(unitDefChange.currentValue, unitPlayerChange, unitResponsesChange);
    } else if (unitResponsesChange?.currentValue &&
      unitResponsesChange.previousValue !== unitResponsesChange.currentValue) {
      this.hasEmittedResponseVisible = false;
      this.handleResponsesChange(unitResponsesChange.currentValue);
      this.sendUnitData();
      this.restartPageValidation(this.pageId());
    } else if (pageIdChange?.previousValue !== pageIdChange?.currentValue) {
      this.restartPageValidation(pageIdChange.currentValue);
    }
  }

  private updateIframeContent(content: string): void {
    if (this.iFrameElement && this.iFrameElement.srcdoc !== content) {
      this.iFrameElement.srcdoc = content;
    }
  }

  private subscribeForIframeLoad(): void {
    this.iframeLoadSubscription?.unsubscribe();
    this.iframeLoadSubscription = null;

    if (!this.iFrameElement) {
      return;
    }

    this.iframeLoadSubscription = fromEvent(this.iFrameElement, 'load')
      .pipe(takeUntil(this.ngUnsubscribe))
      .subscribe(() => {
        this.forwardKeyEvents();
        this.subscribeForIframeAssetErrors();

        if (this.iframeHeightTimeout !== null) {
          clearTimeout(this.iframeHeightTimeout);
        }
        this.iframeHeightTimeout = setTimeout(() => {
          this.iframeHeightTimeout = null;
          this.calculateIFrameHeight();
        }, 500);
      });
  }

  private subscribeForIframeAssetErrors(): void {
    this.iframeAssetErrorSubscription?.unsubscribe();
    this.iframeAssetErrorSubscription = null;

    const iframeDocument = this.iFrameElement?.contentDocument;
    if (!iframeDocument) {
      return;
    }

    this.iframeAssetErrorSubscription = fromEvent<Event>(iframeDocument, 'error', { capture: true })
      .pipe(takeUntil(this.ngUnsubscribe))
      .subscribe(event => {
        const target = event.target as (Element & { currentSrc?: string; src?: string; error?: MediaError | null }) | null;
        if (!target?.isConnected || typeof target.getAttribute !== 'function') {
          return;
        }
        const sourceAttribute = target.getAttribute('src');
        // Aspect clears src after reading media metadata; currentSrc can still contain the old Blob URL.
        if (sourceAttribute !== null && !sourceAttribute.trim()) {
          return;
        }
        const isMedia = target.tagName === 'AUDIO' || target.tagName === 'VIDEO';
        if (isMedia && (
          target.error?.code === 1 || // MEDIA_ERR_ABORTED: the player deliberately stopped the request.
          (sourceAttribute === null && !target.querySelector('source[src]'))
        )) {
          return;
        }
        const failedAssetUrl = sourceAttribute !== null ? target.src : target.currentSrc;
        if (typeof failedAssetUrl === 'string' && this.preparedUnitDefinition?.objectUrls.includes(failedAssetUrl)) {
          this.retryWithOriginalUnitDefinition();
        }
      });
  }

  private resetIframeContent(): void {
    const hostingIframe = this.hostingIframe();
    if (hostingIframe) {
      hostingIframe.nativeElement.srcdoc = '';
    }
  }

  private handleUnitDefChange(
    newUnitDef: string,
    unitPlayerChange?: SimpleChange,
    unitResponsesChange?: SimpleChange
  ): void {
    try {
      const preparedUnitDefinition = prepareEmbeddedReplayAssets(newUnitDef);
      this.releasePreparedUnitDefinition();
      this.preparedUnitDefinition = preparedUnitDefinition;
      this.resetUnitDefinitionFallback(newUnitDef);

      if (unitResponsesChange?.currentValue) {
        this.handleResponsesChange(unitResponsesChange.currentValue);
      }
      if (unitPlayerChange && unitPlayerChange.currentValue !== unitPlayerChange.previousValue && this.iFrameElement) {
        const unitPlayerContent = unitPlayerChange.currentValue || this.unitPlayer() || '';
        this.updateIframeContent(unitPlayerContent);
      }
      // If the player is the same but unitDef changed, send the new unit data via postMessage
      if (!unitPlayerChange || unitPlayerChange.currentValue === unitPlayerChange.previousValue) {
        this.sendUnitData();
      }
    } catch (error) { /* empty */ }
  }

  private handleResponsesChange(unitResponses: Partial<ReplayUnitResponse>): void {
    if (unitResponses?.responses) {
      const dataParts = unitResponses.responses.reduce(
        (acc: { [key: string]: string }, response: { id: string; content: string }) => {
          if (typeof response.content === 'object' && response.content !== null) {
            acc[response.id] = JSON.stringify(response.content);
          } else {
            try {
              JSON.parse(response.content);
              acc[response.id] = response.content;
            } catch (e) {
              acc[response.id] = JSON.stringify(response.content);
            }
          }
          return acc;
        }, {}
      );
      this.dataParts = normalizeMathTextReplayDataParts(
        dataParts,
        this.preparedUnitDefinition?.definition
      );
    }
  }

  constructor() {
    this.subscribeForMessages();
    this.subscribeForValidPages();
  }

  ngAfterViewInit(): void {
    this.iFrameElement = this.hostingIframe()?.nativeElement;
    this.subscribeForIframeLoad();
    const unitPlayer = this.unitPlayer();
    if (this.iFrameElement && unitPlayer) {
      this.updateIframeContent(unitPlayer);
    }
  }

  private forwardKeyEvents(): void {
    this.keyDownSubscription?.unsubscribe();
    this.keyDownSubscription = null;

    const frame = this.iFrameElement;
    if (!frame?.contentWindow) return;
    this.keyDownSubscription = fromEvent<KeyboardEvent>(frame.contentWindow, 'keydown')
      .pipe(takeUntil(this.ngUnsubscribe))
      .subscribe(event => {
        if (event.defaultPrevented || event.isComposing || event.composedPath().some(isPlayerControl)) return;
        const forwarded = new KeyboardEvent('keydown', {
          key: event.key,
          code: event.code,
          location: event.location,
          repeat: event.repeat,
          ctrlKey: event.ctrlKey,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
          metaKey: event.metaKey,
          bubbles: true,
          cancelable: true,
          view: window
        });
        if (!frame.dispatchEvent(forwarded)) event.preventDefault();
      });
  }

  private subscribeForValidPages(requestedPageId?: string): void {
    const pageId$ = new Observable<string>(observer => {
      const getPageId = () => requestedPageId || this.pageId() || '';
      observer.next(getPageId());

      const callback = () => {
        observer.next(getPageId());
      };

      // Use a longer interval to reduce unnecessary checks
      const interval = setInterval(callback, 2000);

      return () => {
        clearInterval(interval);
      };
    });

    this.validPagesSubscription = combineLatest([
      pageId$,
      this.validPages.pipe(debounceTime(2000))
    ]).subscribe({
      next: ([pageId, validPages]) => {
        this.evaluatePageError(pageId, validPages);
      },
      error: () => {
        // Only emit if the error state has changed
        if (this.lastPageError !== 'notInList') {
          this.lastPageError = 'notInList';
          this.invalidPage.emit('notInList');
        }
      }
    });
  }

  private evaluatePageError(
    pageId: string,
    validPages: { pages: string[], current: string }
  ): void {
    // Don't emit error if pageId is empty - it might still be initializing
    if (!pageId) {
      return;
    }

    // Only emit errors if we have valid pages to compare against
    if (validPages.pages.length === 0) {
      return;
    }

    let newPageError: 'notInList' | 'notCurrent' | null = null;

    if (!validPages.pages.includes(pageId)) {
      newPageError = 'notInList';
    } else if (validPages.current !== pageId) {
      newPageError = 'notCurrent';
    }

    // Only emit if the error state has changed to prevent flickering
    if (newPageError !== this.lastPageError) {
      this.lastPageError = newPageError;
      this.invalidPage.emit(newPageError);
    }

    if (newPageError === null) {
      this.cleanupValidPagesSubscription();
    }
  }

  private cleanupValidPagesSubscription(): void {
    this.validPagesSubscription?.unsubscribe();
    this.validPagesSubscription = null;
  }

  private restartPageValidation(requestedPageId?: string): void {
    this.cleanupValidPagesSubscription();
    if (this.lastPageError !== null) {
      this.lastPageError = null;
      this.invalidPage.emit(null);
    }
    this.subscribeForValidPages(requestedPageId);
  }

  private subscribeForMessages(): void {
    this.appService.postMessage$
      .pipe(takeUntil(this.ngUnsubscribe))
      .subscribe((m: MessageEvent) => {
        const msgData = m.data;
        const msgType = msgData.type;
        if (this.isCurrentPlayerMessage(m)) {
          switch (msgType) {
            case 'vopReadyNotification':
            case 'player':
            case 'vo.FromPlayer.ReadyNotification': {
              this.playerApiVersion = getPlayerApiVersion(msgData);
              this.postMessageTarget = m.source as Window;
              this.playerReady.emit();
              this.sendUnitData();
              break;
            }

            case 'vo.FromPlayer.StartedNotification':
              this.confirmUnitDefinitionStarted();
              this.setPageList(this.getValidPagesAsIds(msgData.validPages), msgData.currentPage);
              this.setPresentationStatus(msgData.presentationComplete);
              this.setResponsesStatus(msgData.responsesGiven);
              this.notifyResponseVisible();
              break;

            case 'vopStateChangedNotification':
              this.handlePlayerStateChange(msgData);
              break;

            case 'vo.FromPlayer.ChangedDataTransfer':
              if (this.hasPresentationStarted(msgData.validPages, msgData.currentPage, msgData.presentationComplete)) {
                this.confirmUnitDefinitionStarted();
              }
              this.setPageList(this.getValidPagesAsIds(msgData.validPages), msgData.currentPage);
              this.setPresentationStatus(msgData.presentationComplete);
              this.setResponsesStatus(msgData.responsesGiven);
              this.notifyResponseVisible();
              break;

            case 'vo.FromPlayer.PageNavigationRequest':
              this.snackBar.open(
                this.translateService
                  .instant('player-send-page-navigation-request', { target: msgData.newPage }),
                '',
                { duration: 3000 });
              this.gotoPage({ action: msgData.newPage });
              break;

            case 'vopPageNavigationCommand':
              this.snackBar.open(
                this.translateService
                  .instant('player-send-page-navigation-request', { target: msgData.target }),
                '',
                { duration: 3000 });
              this.gotoPage({ action: msgData.target });
              break;

            case 'vo.FromPlayer.UnitNavigationRequest':
              this.snackBar.open(
                this.translateService
                  .instant('player-send-unit-navigation-request',
                    { target: msgData.navigationTarget }),
                '',
                { duration: 3000 });
              break;

            case 'vopUnitNavigationRequestedNotification':
              this.snackBar.open(
                this.translateService
                  .instant('player-send-unit-navigation-request',
                    { target: msgData.target }),
                '',
                { duration: 3000 });
              break;

            case 'vopWindowFocusChangedNotification':
              if (this.playerApiVersion < 7) this.setFocusStatus(msgData.hasFocus);
              break;

            case 'vopRuntimeErrorNotification':
              if (typeof msgData.code === 'string' && ASSET_RUNTIME_ERROR_CODES.has(msgData.code.toLowerCase().replace(/_/g, '-'))) {
                this.retryWithOriginalUnitDefinition();
              }
              break;

            default:
              break;
          }
        }
      });
  }

  private isCurrentPlayerMessage(event: MessageEvent): boolean {
    if (event.source !== this.iFrameElement?.contentWindow) return false;
    const sessionScoped = [
      'vo.FromPlayer.StartedNotification', 'vopStateChangedNotification',
      'vo.FromPlayer.ChangedDataTransfer', 'vopRuntimeErrorNotification'
    ].includes(event.data.type);
    return !sessionScoped || !this.sessionId || event.data.sessionId === this.sessionId;
  }

  private handlePlayerStateChange({ playerState, unitState, timeStamp }: ReplayStateNotification): void {
    if (this.playerApiVersion >= 7) {
      const timestamp = typeof timeStamp === 'string' ? Date.parse(timeStamp) : NaN;
      if (!Number.isFinite(timestamp) || timestamp < this.lastStateTimestamp) return;
      this.lastStateTimestamp = timestamp;
    }
    if (this.hasPresentationStarted(playerState?.validPages, playerState?.currentPage, unitState?.presentationProgress)) {
      this.confirmUnitDefinitionStarted();
    }
    if (playerState) {
      const pages = this.getValidPagesAsIds(playerState.validPages);
      this.setPageList(pages, playerState.currentPage);
      this.validPages.next({ pages: pages || [], current: playerState.currentPage?.toString() || '' });
    }
    if (unitState?.dataParts) {
      this.responses = Object.values(unitState.dataParts).map(part => JSON.parse(part));
    }
    if (unitState?.presentationProgress !== undefined) this.setPresentationStatus(unitState.presentationProgress);
    if (unitState?.responseProgress !== undefined) this.setResponsesStatus(unitState.responseProgress);
    this.notifyResponseVisible();
  }

  async sendUnitData() {
    this.postUnitDef();
  }

  private notifyResponseVisible(): void {
    if (this.hasEmittedResponseVisible) {
      return;
    }
    this.hasEmittedResponseVisible = true;
    this.responseVisible.emit();
  }

  private postUnitDef(): void {
    if (!this.postMessageTarget || !this.preparedUnitDefinition) {
      return;
    }

    const unitDefStringified = this.useOriginalUnitDefinition ?
      this.originalUnitDefinition :
      this.preparedUnitDefinition?.serializedDefinition;
    if (!unitDefStringified) {
      return;
    }

    this.lastStateTimestamp = -Infinity;
    // A new session also separates delayed teardown messages from the next response's startup.
    if (this.sessionId) {
      this.sessionId = (Number(this.sessionId) + 1).toString();
    } else {
      const array = new Uint32Array(1);
      window.crypto.getRandomValues(array);
      this.sessionId = ((array[0] % 20_000_000) + 10_000_000).toString();
    }
    const postMessageData: { sessionId: string; unitDefinition: string; type?: string; unitState?: object; playerConfig?: object } = {
      sessionId: this.sessionId,
      unitDefinition: unitDefStringified
    };

    if (this.playerApiVersion === 1) {
      postMessageData.type = 'vo.ToPlayer.DataTransfer';
    } else {
      const dataParts = this.dataParts ?
        normalizeMathTextReplayDataParts(this.dataParts, this.preparedUnitDefinition?.definition) :
        this.dataParts;
      const initialProgress = this.playerApiVersion >= 7 ? 'NONE' : 'none';
      this.isLoaded.next(true);
      Object.assign(postMessageData, {
        type: 'vopStartCommand',
        unitState: {
          dataParts,
          presentationProgress: initialProgress,
          responseProgress: initialProgress
        },
        playerConfig: {
          ...getReplayDisplayConfig(this.playerApiVersion, this.printMode()),
          directDownloadUrl: this.fileService.getDirectDownloadLink(),
          startPage: this.pageId() || this.unitResponses()?.unit_state?.CURRENT_PAGE_ID || ''
        }
      });
    }

    this.scheduleUnitDefinitionFallback();
    this.postMessageTarget.postMessage(postMessageData, '*');
  }

  private scheduleUnitDefinitionFallback(): void {
    this.clearUnitDefinitionFallbackTimeout();
    if (
      this.useOriginalUnitDefinition ||
      this.originalUnitDefinitionFallbackAttempted ||
      !this.preparedUnitDefinition?.objectUrls.length
    ) {
      return;
    }

    this.unitStartFallbackTimeout = setTimeout(() => {
      this.unitStartFallbackTimeout = null;
      this.retryWithOriginalUnitDefinition();
    }, UNIT_START_FALLBACK_TIMEOUT_MS);
  }

  private retryWithOriginalUnitDefinition(): void {
    if (
      this.useOriginalUnitDefinition ||
      this.originalUnitDefinitionFallbackAttempted ||
      !this.originalUnitDefinition ||
      !this.preparedUnitDefinition?.objectUrls.length
    ) {
      return;
    }

    this.originalUnitDefinitionFallbackAttempted = true;
    this.useOriginalUnitDefinition = true;
    this.clearUnitDefinitionFallbackTimeout();
    this.postUnitDef();
  }

  private confirmUnitDefinitionStarted(): void {
    this.clearUnitDefinitionFallbackTimeout();
  }

  private hasPresentationStarted(pages?: unknown, currentPage?: string | number | null, progress?: string): boolean {
    // Initial/log-only state reports do not prove startup; progress also covers units without visible pages.
    return ['some', 'complete', 'yes'].includes(String(progress).toLowerCase()) ||
      (currentPage !== undefined && currentPage !== null &&
        !!this.getValidPagesAsIds(pages)?.includes(currentPage.toString()));
  }

  private clearUnitDefinitionFallbackTimeout(): void {
    if (this.unitStartFallbackTimeout !== null) {
      clearTimeout(this.unitStartFallbackTimeout);
      this.unitStartFallbackTimeout = null;
    }
  }

  private resetUnitDefinitionFallback(originalUnitDefinition = ''): void {
    this.clearUnitDefinitionFallbackTimeout();
    this.originalUnitDefinition = originalUnitDefinition;
    this.useOriginalUnitDefinition = false;
    this.originalUnitDefinitionFallbackAttempted = false;
  }

  // ++++++++++++ page nav ++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++
  setPageList(
    validPages?: string[],
    currentPage?: string | number | null
  ): void {
    const normalizedCurrentPage = currentPage?.toString() ?? '';
    this.currentPageId = normalizedCurrentPage;

    if ((validPages instanceof Array)) {
      const newPageList: PageData[] = [];
      if (validPages.length > 1) {
        for (let i = 0; i < validPages.length; i++) {
          if (i === 0) {
            newPageList.push({
              index: -1,
              id: '#previous',
              disabled: validPages[i] === normalizedCurrentPage,
              type: '#previous'
            });
          }

          newPageList.push({
            index: i + 1,
            id: validPages[i],
            disabled: validPages[i] === normalizedCurrentPage,
            type: '#goto'
          });

          if (i === validPages.length - 1) {
            newPageList.push({
              index: -1,
              id: '#next',
              disabled: validPages[i] === normalizedCurrentPage,
              type: '#next'
            });
          }
        }
      }
      this.pageList = newPageList;
    } else if (this.pageList.length > 1 && currentPage !== undefined) {
      const currentPageIndex = this.pageList
        .findIndex(page => page.id === normalizedCurrentPage && page.type === '#goto');

      this.pageList.forEach((page, index) => {
        page.disabled = page.type === '#goto' && index === currentPageIndex;
      });

      if (currentPageIndex === 1) {
        this.pageList[0].disabled = true;
        this.pageList[this.pageList.length - 1].disabled = false;
      } else {
        this.pageList[0].disabled = false;
        this.pageList[this.pageList.length - 1].disabled = currentPageIndex === this.pageList.length - 2;
      }
    }
  }

  private calculateIFrameHeight(): number | undefined {
    const iframeDoc = this.iFrameElement?.contentDocument || this.iFrameElement?.contentWindow?.document;
    const height = iframeDoc && iframeDoc.body.offsetHeight;
    if (height) {
      if (this.iFrameElement) {
        if (this.printMode()) {
          // Set the height directly on the iframe element when in print mode
          this.iFrameElement.style.minHeight = `${height}px`;
        } else {
          // Reset the min-height when not in print mode
          this.iFrameElement.style.minHeight = '';
        }
      }
      return height;
    }
    return undefined;
  }

  setPresentationStatus(status: string): void {
    const statusMapping: Record<string, Progress> = {
      yes: 'complete',
      complete: 'complete',
      no: 'some',
      some: 'some'
    };

    this.presentationProgress = statusMapping[String(status).toLowerCase()] || 'none';
  }

  setResponsesStatus(status: string): void {
    const statusMap: { [key: string]: Progress } = {
      all: 'complete',
      complete: 'complete',
      yes: 'some',
      some: 'some'
    };

    this.responseProgress = statusMap[String(status).toLowerCase()] || 'none';
  }

  setFocusStatus(status: boolean): void {
    this.hasFocus = status;
  }

  gotoPage(target: { action: string; index?: number }): void {
    const { action, index = 0 } = target;
    let nextPageId = '';

    if (action === '#next' || action === '#previous') {
      const currentPageIndex = this.findCurrentPageIndex();
      if (currentPageIndex !== -1) {
        nextPageId = this.getAdjacentPageId(action, currentPageIndex);
      }
    } else if (action === '#goto') {
      nextPageId = this.getTargetPageId(index);
    } else if (index === 0) {
      // Call from player
      nextPageId = action;
    }

    if (nextPageId && this.postMessageTarget) {
      this.sendPageNavigationMessage(nextPageId);
    }
  }

  navigateToPage(pageId: string): boolean {
    if (!pageId || !this.postMessageTarget) {
      return false;
    }

    const isCurrentPage = this.currentPageId === pageId;
    this.hasEmittedResponseVisible = false;
    this.restartPageValidation(pageId);
    this.sendPageNavigationMessage(pageId);
    if (isCurrentPage) {
      this.notifyResponseVisible();
    }
    return true;
  }

  /**
   * Finds the index of the current (disabled) page in the page list.
   * @returns The current page's index or -1 if not found.
   */
  private findCurrentPageIndex(): number {
    return this.pageList.findIndex(page => page.index > 0 && page.disabled);
  }

  /**
   * Gets the ID of the adjacent page (next or previous) based on the current page index.
   * @param action - The navigation action ('#next' or '#previous').
   * @param currentPageIndex - The index of the current page.
   * @returns The ID of the adjacent page or an empty string if invalid.
   */
  private getAdjacentPageId(action: string, currentPageIndex: number): string {
    if (action === '#next' && currentPageIndex < this.pageList.length - 1) {
      return this.pageList[currentPageIndex + 1]?.id || '';
    } if (action === '#previous' && currentPageIndex > 0) {
      return this.pageList[currentPageIndex - 1]?.id || '';
    }
    return '';
  }

  /**
   * Gets the ID of the target page by index, ensuring it's within a valid range.
   * @param index - The index of the target page.
   * @returns The ID of the target page or an empty string if invalid.
   */
  private getTargetPageId(index: number): string {
    return index > 0 && index < this.pageList.length ? this.pageList[index]?.id || '' : '';
  }

  /**
   * Sends a postMessage to navigate to a specific page.
   * @param pageId - The ID of the page to navigate to.
   */
  private sendPageNavigationMessage(pageId: string): void {
    const messageType =
      this.playerApiVersion === 1 ?
        'vo.ToPlayer.NavigateToPage' :
        'vopPageNavigationCommand';

    const messagePayload =
      this.playerApiVersion === 1 ?
        { type: messageType, sessionId: this.sessionId, newPage: pageId } :
        { type: messageType, sessionId: this.sessionId, target: pageId };

    this.postMessageTarget?.postMessage(messagePayload, '*');
  }

  private getValidPagesAsIds(pages?: unknown): string[] | undefined {
    if (pages === undefined || pages === null) {
      return undefined;
    }
    if (Array.isArray(pages)) {
      return pages.map((p: unknown) => {
        if (typeof p === 'object' && p !== null && 'id' in p) {
          return (p as { id: unknown }).id?.toString() || '';
        }
        return String(p);
      });
    }
    return Object.keys(pages as Record<string, unknown>);
  }

  ngOnDestroy(): void {
    this.resetUnitDefinitionFallback();
    this.releasePreparedUnitDefinition();
    this.iframeLoadSubscription?.unsubscribe();
    this.iframeLoadSubscription = null;
    this.iframeAssetErrorSubscription?.unsubscribe();
    this.iframeAssetErrorSubscription = null;
    this.keyDownSubscription?.unsubscribe();
    this.keyDownSubscription = null;
    if (this.iframeHeightTimeout !== null) {
      clearTimeout(this.iframeHeightTimeout);
      this.iframeHeightTimeout = null;
    }

    this.ngUnsubscribe.next();
    this.ngUnsubscribe.complete();

    if (this.validPagesSubscription) {
      this.validPagesSubscription.unsubscribe();
      this.validPagesSubscription = null;
    }
  }

  private releasePreparedUnitDefinition(): void {
    releaseEmbeddedReplayAssets(this.preparedUnitDefinition);
    this.preparedUnitDefinition = undefined;
  }
}
