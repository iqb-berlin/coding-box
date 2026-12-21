import {
  ChangeDetectionStrategy, Component, DestroyRef, inject, OnInit, signal
} from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import {
  firstValueFrom, of, timer
} from 'rxjs';
import {
  exhaustMap,
  filter,
  finalize,
  switchMap,
  take,
  takeUntil,
  tap
} from 'rxjs/operators';
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogModule,
  MatDialogRef
} from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckbox } from '@angular/material/checkbox';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import { MatTabsModule } from '@angular/material/tabs';
import { MatExpansionModule } from '@angular/material/expansion';
import { FormsModule } from '@angular/forms';
import { SelectionModel } from '@angular/cdk/collections';
import { ScrollingModule } from '@angular/cdk/scrolling';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { ProgressComponent } from '../../../shared/components/progress/progress.component';
import { ValidationResourceDialogsService } from './validation-resource-dialogs.service';
import { TestTakerSelectionService } from './test-taker-selection.service';
import { applyTestletExclusion } from './testlet-exclusion-policy';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import { activateOnKeyboard } from '../../../shared/utils/keyboard-activation.util';
import { WorkspaceService } from '../../../workspace/services/workspace.service';
import { FileService } from '../../../shared/services/file/file.service';
import { TestResultService } from '../../../shared/services/test-result/test-result.service';
import {
  DuplicateTestTaker,
  FileValidationResultDto,
  GeoGebraValidationResult,
  ReplayCompatibilityWarning,
  UnusedTestFile
} from '../../../../../../../api-dto/files/file-validation-result.dto';
import {
  AffectedUnitsDialogComponent,
  AffectedUnitsDialogResult
} from './affected-units-dialog.component';
import { BookletInfoDto } from '../../../../../../../api-dto/booklet-info/booklet-info.dto';
import { ValidationService } from '../../../shared/services/validation/validation.service';
import { ValidationTaskDto } from '../../../models/validation-task.dto';
import { ResourcePackagesDialogComponent } from '../resource-packages-dialog/resource-packages-dialog.component';

import {
  buildFilesValidationViewModel,
  createEmptyValidationSummary,
  ExpandedFilesLists,
  FilteredTestTaker,
  FilesValidation,
  FilesValidationView,
  isValidationUnitIgnored,
  SUMMARY_CARDS, UNIT_FILE_CARDS, ValidationIgnoreContext, ValidationSummary
} from './files-validation-view-model';

const VALIDATION_REFRESH_POLL_INTERVAL_MS = 300;

@Component({
  selector: 'coding-box-files-validation-dialog',
  templateUrl: './files-validation.component.html',
  imports: [
    MatDialogModule,
    MatButtonModule,
    TranslateModule,
    MatIcon,
    MatTabsModule,
    MatTooltip,
    MatCheckbox,
    FormsModule,
    ScrollingModule,
    MatExpansionModule,
    MatProgressSpinnerModule,
    ProgressComponent
  ],
  providers: [TestTakerSelectionService, ValidationResourceDialogsService],
  styleUrls: ['./files-validation.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class FilesValidationDialogComponent implements OnInit {
  private readonly uiTranslate = injectUiTranslator();

  protected readonly onActionKeydown = activateOnKeyboard;

  dialogRef = inject<MatDialogRef<FilesValidationDialogComponent>>(MatDialogRef);
  private dialog = inject(MatDialog);
  private readonly destroyRef = inject(DestroyRef);

  data = inject<{
    validationResults: FilesValidation[];
    filteredTestTakers?: FilteredTestTaker[];
    duplicateTestTakers?: DuplicateTestTaker[];
    unusedTestFiles?: UnusedTestFile[];
    geogebra?: GeoGebraValidationResult;
    replayCompatibilityWarnings?: ReplayCompatibilityWarning[];
    workspaceId?: number;
  }>(MAT_DIALOG_DATA);

  readonly expandedFilesLists = signal<Map<string, ExpandedFilesLists>>(new Map());

  private readonly resources = inject(ValidationResourceDialogsService);
  readonly testTakers = inject(TestTakerSelectionService);
  private readonly testTakersBusy$ = toObservable(this.testTakers.busy);
  protected readonly duplicateTestTakers = signal<DuplicateTestTaker[]>([]);
  readonly unusedTestFiles = signal<UnusedTestFile[]>([]);
  protected readonly geogebra = signal<GeoGebraValidationResult | undefined>(undefined);
  protected readonly replayCompatibilityWarnings = signal<ReplayCompatibilityWarning[]>([]);
  protected readonly summaryCards = SUMMARY_CARDS;

  protected readonly unitFileCards = UNIT_FILE_CARDS;
  protected readonly validationResults = signal<FilesValidationView[]>([]);

  readonly duplicateSelection = signal(new Map<string, string>()); // Maps login to selected testTaker file

  unusedFilesSelection = new SelectionModel<UnusedTestFile>(true, []);
  protected readonly allUnusedFilesSelected = signal(false);
  protected readonly isDeletingUnusedFiles = signal(false);

  protected readonly isResolvingDuplicates = signal(false);

  readonly ignoredUnits = signal(new Set<string>());
  readonly ignoredBooklets = signal(new Set<string>());
  readonly ignoredTestlets = signal<{
    bookletId: string;
    testletId: string;
  }[]>([]);

  protected readonly bookletData = signal<Map<string, BookletInfoDto>>(new Map());
  protected readonly expandedBooklets = signal<Set<string>>(new Set());
  protected readonly loadingBooklets = signal<Set<string>>(new Set());
  protected readonly isApplyingTestletBulk = signal(false);
  protected readonly selectedTabIndex = signal(0);

  private workspaceService = inject(WorkspaceService);
  private fileService = inject(FileService);
  private testResultService = inject(TestResultService);
  private snackBar = inject(MatSnackBar);
  private validationService = inject(ValidationService);
  private translate = inject(TranslateService);

  protected readonly isRefreshingValidation = signal(false);
  protected readonly refreshValidationProgress = signal(0);
  protected readonly refreshValidationProgressMessage = signal('');
  protected readonly isInstallingCompatibleAspectPlayer = signal(false);

  readonly summary = signal<ValidationSummary>(createEmptyValidationSummary());

  readonly expandedSummaryLists = signal<Set<string>>(new Set());

  protected toggleSummaryList(section: string): void {
    this.expandedSummaryLists.update(value => {
      const next = new Set(value);
      if (next.has(section)) {
        next.delete(section);
      } else {
        next.add(section);
      }
      return next;
    });
  }

  protected isSummaryListExpanded(section: string): boolean {
    return this.expandedSummaryLists().has(section);
  }

  private validationIgnoreContext(): ValidationIgnoreContext {
    return {
      ignoredUnits: this.ignoredUnits(),
      ignoredBooklets: this.ignoredBooklets(),
      ignoredTestlets: this.ignoredTestlets(),
      bookletData: this.bookletData()
    };
  }

  private rebuildValidationResults(): void {
    const view = buildFilesValidationViewModel(this.data.validationResults || [], this.validationIgnoreContext());
    this.validationResults.set(view.results);
    this.summary.set(view.summary);
  }

  private resetExpandedFilesLists(results: FilesValidation[]): void {
    const previous = this.expandedFilesLists();
    const next = new Map<string, ExpandedFilesLists>();
    results.forEach(val => {
      const prev = previous.get(val.testTaker);
      next.set(val.testTaker, {
        booklets: prev?.booklets || false,
        units: prev?.units || false,
        schemes: prev?.schemes || false,
        schemer: prev?.schemer || false,
        definitions: prev?.definitions || false,
        player: prev?.player || false,
        metadata: prev?.metadata || false
      });
    });
    this.expandedFilesLists.set(next);
  }

  private resetDuplicateSelection(): void {
    const next = new Map<string, string>();
    this.duplicateTestTakers().forEach(duplicate => {
      if (duplicate.occurrences.length > 0) {
        next.set(duplicate.login, duplicate.occurrences[0].testTaker);
      }
    });
    this.duplicateSelection.set(next);
  }

  private applyValidationResultData(resultDto: FileValidationResultDto): void {
    const filteredResults = (resultDto.validationResults || []).filter(v => !!v?.testTaker) as FilesValidation[];
    this.data.validationResults = filteredResults;
    this.testTakers.refresh(resultDto.filteredTestTakers || []);
    this.duplicateTestTakers.set(resultDto.duplicateTestTakers || []);
    this.unusedTestFiles.set(resultDto.unusedTestFiles || []);
    this.geogebra.set(resultDto.geogebra);
    this.replayCompatibilityWarnings.set(resultDto.replayCompatibilityWarnings || []);

    this.unusedFilesSelection.clear();
    this.allUnusedFilesSelected.set(false);
    this.resetDuplicateSelection();

    this.resetExpandedFilesLists(filteredResults);
    this.rebuildValidationResults();
  }

  private refreshValidationData(successMessage?: string): void {
    if (!this.data.workspaceId || this.isRefreshingValidation()) {
      return;
    }

    const workspaceId = this.data.workspaceId;
    this.isRefreshingValidation.set(true);
    this.refreshValidationProgress.set(0);
    this.refreshValidationProgressMessage.set(this.uiTranslate('ui-text.files-validation.checking-changes'));

    // Finish any selection or save started before the refresh. Check the live
    // signal because the observable may replay the previous state.
    const waitingForSave = !!this.testTakers.saving();
    const ready = this.testTakers.busy() ?
      this.testTakersBusy$.pipe(filter(() => !this.testTakers.busy()), take(1)) :
      of(false);
    ready.pipe(
      switchMap(() => this.validationService.createValidationTask(workspaceId, 'testFiles')),
      switchMap(task => this.waitForValidationTask(workspaceId, task)),
      switchMap(task => {
        if (task.status === 'failed') {
          throw new Error(task.error || this.uiTranslate('ui-text.files-validation.validation-failed'));
        }
        this.refreshValidationProgress.set(100);
        this.refreshValidationProgressMessage.set(task.progress_message || this.uiTranslate('test-files.validation.loading-result'));

        return this.validationService.getValidationResults(workspaceId, task.id);
      }),
      takeUntil(this.dialogRef.beforeClosed()),
      takeUntilDestroyed(this.destroyRef),
      finalize(() => {
        this.isRefreshingValidation.set(false);
      })
    ).subscribe({
      next: response => {
        if (typeof response === 'boolean') {
          this.snackBar.open(this.uiTranslate('ui-text.files-validation.refresh-unavailable'), 'OK', { duration: 3000 });
          return;
        }

        const saveIncomplete = waitingForSave && this.testTakers.selectedCount() > 0;
        this.applyValidationResultData(response as FileValidationResultDto);
        if (successMessage && !saveIncomplete) {
          this.snackBar.open(successMessage, 'OK', { duration: 2500 });
        }
      },
      error: () => {
        this.snackBar.open(this.uiTranslate('ui-text.files-validation.refresh-failed'), 'OK', { duration: 3000 });
      }
    });
  }

  private waitForValidationTask(
    workspaceId: number,
    task: ValidationTaskDto
  ) {
    this.updateRefreshValidationProgress(task);
    if (task.status === 'completed' || task.status === 'failed') {
      return of(task);
    }

    return timer(0, VALIDATION_REFRESH_POLL_INTERVAL_MS).pipe(
      exhaustMap(() => this.validationService.getValidationTask(workspaceId, task.id)),
      tap(nextTask => this.updateRefreshValidationProgress(nextTask)),
      filter(nextTask => nextTask.status !== 'pending' && nextTask.status !== 'processing'),
      take(1)
    );
  }

  private updateRefreshValidationProgress(task: ValidationTaskDto): void {
    const progress = task.progress ?? 0;
    this.refreshValidationProgress.set(Math.max(this.refreshValidationProgress(), progress));
    if (task.progress_message) {
      this.refreshValidationProgressMessage.set(`${this.refreshValidationProgress()}% - ${task.progress_message}`);
    } else {
      this.refreshValidationProgressMessage.set(this.refreshValidationProgress() >= 100 ?
        this.uiTranslate('test-files.validation.loading-result') :
        this.uiTranslate('ui-text.files-validation.progress', { value1: this.refreshValidationProgress() }));
    }
  }

  protected openGeoGebraResourcePackagesDialog(): void {
    if (!this.data.workspaceId) {
      this.snackBar.open(this.uiTranslate('ui-text.coding-management.no-workspace'), 'OK', { duration: 3000 });
      return;
    }

    const dialogRef = this.dialog.open(ResourcePackagesDialogComponent, {
      width: '94vw',
      maxWidth: '1440px',
      maxHeight: '94vh',
      data: {
        workspaceId: this.data.workspaceId
      }
    });

    dialogRef.afterClosed().pipe(takeUntilDestroyed(this.destroyRef)).subscribe(result => {
      if (result === true) {
        this.refreshValidationData(this.uiTranslate('ui-text.files-validation.geogebra-updated'));
      }
    });
  }

  protected installCompatibleAspectPlayer(): void {
    if (!this.data.workspaceId || this.isInstallingCompatibleAspectPlayer()) {
      return;
    }

    this.isInstallingCompatibleAspectPlayer.set(true);

    this.fileService.installCompatibleAspectPlayer(this.data.workspaceId)
      .pipe(finalize(() => {
        this.isInstallingCompatibleAspectPlayer.set(false);
      })).pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.refreshValidationData(
            this.translate.instant('files-validation.replay-compatibility.install-success')
          );
        },
        error: () => {
          this.snackBar.open(
            this.translate.instant('files-validation.replay-compatibility.install-error'),
            'OK',
            { duration: 3000 }
          );
        }
      });
  }

  protected openAffectedUnitsDialog(title: string, units: string[], onSelect: (unitId: string) => void): void {
    if (!units || units.length === 0) {
      return;
    }

    const ref = this.dialog.open<
      AffectedUnitsDialogComponent,
      { title: string; units: string[] },
      AffectedUnitsDialogResult
    >(AffectedUnitsDialogComponent, {
      width: '600px',
      maxWidth: '95vw',
      data: {
        title,
        units
      }
    });

    ref.afterClosed().pipe(takeUntilDestroyed(this.destroyRef)).subscribe(result => {
      if (result?.unitId) {
        onSelect(result.unitId);
      }
    });
  }

  constructor() {
    if (this.data) {
      if (this.data.validationResults) {
        this.resetExpandedFilesLists(this.data.validationResults);
        this.rebuildValidationResults();
      }

      if (this.data.filteredTestTakers) {
        this.testTakers.replace(this.data.filteredTestTakers);
      }

      if (this.data.duplicateTestTakers) {
        this.duplicateTestTakers.set(this.data.duplicateTestTakers);

        this.resetDuplicateSelection();
      }

      if (this.data.unusedTestFiles) {
        this.unusedTestFiles.set(this.data.unusedTestFiles);
      }

      if (this.data.geogebra) {
        this.geogebra.set(this.data.geogebra);
      }

      if (this.data.replayCompatibilityWarnings) {
        this.replayCompatibilityWarnings.set(this.data.replayCompatibilityWarnings);
      }
    }
  }

  ngOnInit(): void {
    if (this.data.workspaceId) {
      this.loadWorkspaceSettings();
    }
  }

  loadWorkspaceSettings(): void {
    if (!this.data.workspaceId) return;
    this.workspaceService.getWorkspaceSettings(this.data.workspaceId).pipe(takeUntilDestroyed(this.destroyRef)).subscribe(settings => {
      this.ignoredUnits.set(new Set((settings.ignoredUnits || []).map(u => u.toUpperCase())));
      this.ignoredBooklets.set(new Set((settings.ignoredBooklets || []).map(b => b.toUpperCase())));
      this.ignoredTestlets.set((settings.ignoredTestlets || []).map(t => ({ bookletId: t.bookletId.toUpperCase(), testletId: t.testletId.toUpperCase() })));
      this.rebuildValidationResults();
    });
  }

  protected isUnitIgnored(unit: string, parents?: string[]): boolean {
    return isValidationUnitIgnored(unit, this.validationIgnoreContext(), parents);
  }

  protected isBookletIgnored(booklet: string): boolean {
    return !!booklet && this.ignoredBooklets().has(booklet.toUpperCase());
  }

  protected isTestletIgnored(bookletId: string, testletId: string): boolean {
    if (!bookletId || !testletId) return false;
    const normBooklet = bookletId.toUpperCase();
    const normTestlet = testletId.toUpperCase();
    return this.ignoredTestlets().some(t => t.bookletId === normBooklet && t.testletId === normTestlet);
  }

  protected hasIgnoredTestlets(bookletId: string): boolean {
    if (!bookletId) return false;
    const normBooklet = bookletId.toUpperCase();
    return this.ignoredTestlets().some(t => t.bookletId === normBooklet);
  }

  private getExistingBookletIdsFromValidation(): string[] {
    const bookletIds = new Set<string>();
    this.validationResults().forEach(result => {
      result.booklets.files.forEach(file => {
        if (file.exists && file.filename) {
          bookletIds.add(file.filename.toUpperCase());
        }
      });
    });
    return Array.from(bookletIds);
  }

  private async ensureBookletData(bookletId: string): Promise<BookletInfoDto | null> {
    const normalizedBookletId = bookletId.toUpperCase();
    const cached = this.bookletData().get(normalizedBookletId);
    if (cached) {
      return cached;
    }
    if (!this.data.workspaceId) {
      return null;
    }

    try {
      this.loadingBooklets.update(value => {
        const next = new Set(value);
        next.add(normalizedBookletId);
        return next;
      });
      const info = await firstValueFrom(
        this.fileService.getBookletInfo(this.data.workspaceId, normalizedBookletId)
      );
      this.bookletData.update(value => {
        const next = new Map(value);
        next.set(normalizedBookletId, info);
        return next;
      });
      return info;
    } catch {
      return null;
    } finally {
      this.loadingBooklets.update(value => {
        const next = new Set(value);
        next.delete(normalizedBookletId);
        return next;
      });
    }
  }

  private async findBookletsWithTestlet(testletId: string): Promise<string[]> {
    const normalizedTestletId = testletId.toUpperCase();
    const bookletIds = this.getExistingBookletIdsFromValidation();
    const matchingBooklets: string[] = [];

    for (const bookletId of bookletIds) {
      const info = await this.ensureBookletData(bookletId);
      if (!info?.testlets?.length) {
        continue;
      }

      const hasTestlet = info.testlets.some(
        testlet => (testlet.id || '').toUpperCase() === normalizedTestletId
      );
      if (hasTestlet) {
        matchingBooklets.push(bookletId);
      }
    }

    return matchingBooklets;
  }

  private applyTestletIgnoreToBooklets(
    bookletIds: string[],
    testletId: string,
    shouldIgnore: boolean
  ): { nextIgnoredTestlets: { bookletId: string; testletId: string }[]; changedCount: number } { return applyTestletExclusion(this.ignoredTestlets(), bookletIds, testletId, shouldIgnore); }

  protected toggleBookletExpand(bookletId: string): void {
    if (!bookletId) return;
    const normalized = bookletId.toUpperCase();

    if (this.expandedBooklets().has(normalized)) {
      this.expandedBooklets.update(value => {
        const next = new Set(value);
        next.delete(normalized);
        return next;
      });
    } else {
      this.expandedBooklets.update(value => {
        const next = new Set(value);
        next.add(normalized);
        return next;
      });
      if (!this.bookletData().has(normalized) && !this.loadingBooklets().has(normalized)) {
        this.loadBookletData(normalized);
      }
    }
  }

  private loadBookletData(bookletId: string): void {
    if (!this.data.workspaceId || !bookletId) return;
    this.loadingBooklets.update(value => {
      const next = new Set(value);
      next.add(bookletId);
      return next;
    });
    this.fileService.getBookletInfo(this.data.workspaceId, bookletId).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: info => {
        this.bookletData.update(value => {
          const next = new Map(value);
          next.set(bookletId, info);
          return next;
        });
        this.loadingBooklets.update(value => {
          const next = new Set(value);
          next.delete(bookletId);
          return next;
        });
      },
      error: () => {
        this.loadingBooklets.update(value => {
          const next = new Set(value);
          next.delete(bookletId);
          return next;
        });
      }
    });
  }

  private saveCurrentWorkspaceSettings(onSuccess: (message: string) => void, onRevert: () => void): void {
    if (!this.data.workspaceId) return;
    const settings = {
      ignoredUnits: Array.from(this.ignoredUnits()),
      ignoredBooklets: Array.from(this.ignoredBooklets()),
      ignoredTestlets: this.ignoredTestlets()
    };
    this.workspaceService.saveWorkspaceSettings(this.data.workspaceId, settings).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: success => {
        if (success) {
          if (this.data.workspaceId) {
            this.testResultService.invalidateCache(this.data.workspaceId);
          }
          onSuccess(this.uiTranslate('ws-admin.workspace-settings-changed'));
          this.refreshValidationData(this.uiTranslate('ui-text.files-validation.results-updated'));
        } else {
          onRevert();
          this.snackBar.open(this.uiTranslate('ui-text.files-validation.save-failed'), 'OK', { duration: 3000 });
        }
      },
      error: () => {
        onRevert();
        this.snackBar.open(this.uiTranslate('ui-text.files-validation.save-failed'), 'OK', { duration: 3000 });
      }
    });
  }

  protected toggleUnitIgnore(unit: string): void {
    if (!unit || !this.data.workspaceId) return;
    const normalized = unit.toUpperCase();

    if (this.ignoredUnits().has(normalized)) {
      this.ignoredUnits.update(value => {
        const next = new Set(value);
        next.delete(normalized);
        return next;
      });
      this.saveCurrentWorkspaceSettings(() => this.snackBar.open(this.uiTranslate('ui-text.files-validation.unit-restored'), 'OK', { duration: 3000 }), () => this.ignoredUnits.update(value => {
        const next = new Set(value);
        next.add(normalized);
        return next;
      }));
    } else {
      this.ignoredUnits.update(value => {
        const next = new Set(value);
        next.add(normalized);
        return next;
      });
      this.saveCurrentWorkspaceSettings(() => this.snackBar.open(this.uiTranslate('ui-text.files-validation.unit-ignored'), 'OK', { duration: 3000 }), () => this.ignoredUnits.update(value => {
        const next = new Set(value);
        next.delete(normalized);
        return next;
      }));
    }
  }

  protected toggleBookletIgnore(booklet: string): void {
    if (!booklet || !this.data.workspaceId) return;
    const normalized = booklet.toUpperCase();

    if (this.ignoredBooklets().has(normalized)) {
      this.ignoredBooklets.update(value => {
        const next = new Set(value);
        next.delete(normalized);
        return next;
      });
      this.saveCurrentWorkspaceSettings(() => this.snackBar.open(this.uiTranslate('ui-text.files-validation.booklet-restored'), 'OK', { duration: 3000 }), () => this.ignoredBooklets.update(value => {
        const next = new Set(value);
        next.add(normalized);
        return next;
      }));
    } else {
      this.ignoredBooklets.update(value => {
        const next = new Set(value);
        next.add(normalized);
        return next;
      });
      this.saveCurrentWorkspaceSettings(() => this.snackBar.open(this.uiTranslate('ui-text.files-validation.booklet-ignored'), 'OK', { duration: 3000 }), () => this.ignoredBooklets.update(value => {
        const next = new Set(value);
        next.delete(normalized);
        return next;
      }));
    }
  }

  protected toggleTestletIgnore(bookletId: string, testletId: string): void {
    if (!bookletId || !testletId || !this.data.workspaceId) return;
    const normBooklet = bookletId.toUpperCase();
    const normTestlet = testletId.toUpperCase();

    const index = this.ignoredTestlets().findIndex(t => t.bookletId === normBooklet && t.testletId === normTestlet);

    if (index >= 0) {
      this.ignoredTestlets.update(value => {
        const next = [...value];
        next.splice(index, 1);
        return next;
      });
      this.saveCurrentWorkspaceSettings(
        () => this.snackBar.open(this.uiTranslate('ui-text.files-validation.testlet-restored'), 'OK', { duration: 3000 }),
        () => this.ignoredTestlets.update(value => [...value, { bookletId: normBooklet, testletId: normTestlet }])
      );
    } else {
      this.ignoredTestlets.update(value => [...value, { bookletId: normBooklet, testletId: normTestlet }]);
      this.saveCurrentWorkspaceSettings(
        () => this.snackBar.open(this.uiTranslate('ui-text.files-validation.testlet-ignored'), 'OK', { duration: 3000 }),
        () => this.ignoredTestlets.update(value => {
          const next = [...value];
          next.splice(this.ignoredTestlets().findIndex(t => t.bookletId === normBooklet && t.testletId === normTestlet), 1);
          return next;
        })
      );
    }
  }

  async toggleTestletIgnoreForAllBooklets(bookletId: string, testletId: string): Promise<void> {
    if (!bookletId || !testletId || !this.data.workspaceId || this.isApplyingTestletBulk()) {
      return;
    }

    const normalizedBookletId = bookletId.toUpperCase();
    const normalizedTestletId = testletId.toUpperCase();
    const shouldIgnore = !this.isTestletIgnored(normalizedBookletId, normalizedTestletId);

    this.isApplyingTestletBulk.set(true);

    try {
      const matchingBooklets = await this.findBookletsWithTestlet(normalizedTestletId);
      if (matchingBooklets.length === 0) {
        this.snackBar.open(this.uiTranslate('ui-text.files-validation.no-matching-booklets'), 'OK', { duration: 3000 });
        return;
      }

      const previousIgnoredTestlets = [...this.ignoredTestlets()];
      const { nextIgnoredTestlets, changedCount } = this.applyTestletIgnoreToBooklets(
        matchingBooklets,
        normalizedTestletId,
        shouldIgnore
      );

      if (changedCount === 0) {
        const unchangedMessage = shouldIgnore ?
          this.uiTranslate('ui-text.files-validation.testlet-already-ignored') :
          this.uiTranslate('ui-text.files-validation.testlet-already-restored');
        this.snackBar.open(unchangedMessage, 'OK', { duration: 3000 });
        return;
      }

      this.ignoredTestlets.set(nextIgnoredTestlets);
      this.saveCurrentWorkspaceSettings(
        () => {
          const bookletLabel = changedCount === 1 ? this.uiTranslate('ui-text.files-validation.one-booklet') : this.uiTranslate('ui-text.files-validation.booklet-count', { changedCount: changedCount });
          const actionLabel = shouldIgnore ? this.uiTranslate('ui-text.files-validation.ignored') : this.uiTranslate('ui-text.files-validation.restored');
          this.snackBar.open(this.uiTranslate('ui-text.files-validation.testlet-bulk-result', { bookletLabel: bookletLabel, actionLabel: actionLabel }), 'OK', { duration: 3000 });
        },
        () => {
          this.ignoredTestlets.set(previousIgnoredTestlets);
        }
      );
    } finally {
      this.isApplyingTestletBulk.set(false);
    }
  }

  readonly filesDeleted = signal(false);

  protected toggleUnusedFilesSelection(file: UnusedTestFile): void {
    this.unusedFilesSelection.toggle(file);
    this.checkIfAllUnusedFilesSelected();
  }

  protected toggleAllUnusedFilesSelection(): void {
    if (this.allUnusedFilesSelected()) {
      this.unusedFilesSelection.clear();
      this.allUnusedFilesSelected.set(false);
    } else {
      this.unusedFilesSelection.select(...this.unusedTestFiles());
      this.allUnusedFilesSelected.set(true);
    }
  }

  checkIfAllUnusedFilesSelected(): void {
    this.allUnusedFilesSelected.set(this.unusedTestFiles().length > 0 &&
    this.unusedFilesSelection.selected.length === this.unusedTestFiles().length);
  }

  deleteSelectedUnusedFiles(): void {
    if (!this.data.workspaceId || this.unusedFilesSelection.selected.length === 0 || this.isDeletingUnusedFiles()) {
      return;
    }

    this.isDeletingUnusedFiles.set(true);
    const idsToDelete = this.unusedFilesSelection.selected.map(f => f.id);

    this.fileService.deleteFilesWithResult(this.data.workspaceId, idsToDelete).pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: result => {
          this.isDeletingUnusedFiles.set(false);
          if (result.success) {
            this.filesDeleted.set(true);
            this.unusedTestFiles.set(this.unusedTestFiles().filter(f => !idsToDelete.includes(f.id)));
            this.unusedFilesSelection.clear();
            this.checkIfAllUnusedFilesSelected();
            this.refreshValidationData(this.uiTranslate('ui-text.files-validation.results-updated'));
            this.snackBar.open(this.uiTranslate('ui-text.files-validation.files-deleted'), 'OK', { duration: 3000 });
          } else {
            if (result.requestHandled) {
              this.filesDeleted.set(true);
              this.unusedFilesSelection.clear();
              this.checkIfAllUnusedFilesSelected();
              this.refreshValidationData();
            }
            this.snackBar.open(this.uiTranslate('ui-text.files-validation.files-delete-failed'), this.uiTranslate('ws-admin.export-options.item-dataset-diagnostics-severity-error'), { duration: 3000 });
          }
        },
        error: () => {
          this.isDeletingUnusedFiles.set(false);
          this.snackBar.open(this.uiTranslate('ui-text.files-validation.files-delete-failed'), this.uiTranslate('ws-admin.export-options.item-dataset-diagnostics-severity-error'), { duration: 3000 });
        }
      });
  }

  protected close(): void {
    this.dialogRef.close(this.filesDeleted());
  }

  // Select which occurrence of a duplicate test taker to keep
  protected selectDuplicateOccurrence(login: string, testTaker: string): void {
    this.duplicateSelection.update(value => {
      const next = new Map(value);
      next.set(login, testTaker);
      return next;
    });
  }

  // Get the selected occurrence for a duplicate test taker
  protected getSelectedOccurrence(login: string): string | undefined {
    return this.duplicateSelection().get(login);
  }

  // Resolve duplicate test takers by keeping only the selected occurrences
  protected resolveDuplicateTestTakers(): void {
    if (!this.data.workspaceId || this.duplicateTestTakers().length === 0 || this.isResolvingDuplicates()) {
      return;
    }

    this.isResolvingDuplicates.set(true);

    // Create a map of login -> selected testTaker file
    const resolutionMap = new Map<string, string>();
    this.duplicateTestTakers().forEach(duplicate => {
      const selectedTestTaker = this.duplicateSelection().get(duplicate.login);
      if (selectedTestTaker) {
        resolutionMap.set(duplicate.login, selectedTestTaker);
      }
    });

    // Call service to resolve duplicates
    this.workspaceService.resolveDuplicateTestTakers(this.data.workspaceId, Object.fromEntries(resolutionMap)).pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: success => {
          if (success) {
            // Remove resolved duplicates from the list
            // Remove resolved duplicates from the list
            this.duplicateTestTakers.set([]);
          }
          this.isResolvingDuplicates.set(false);
        },
        error: () => {
          this.isResolvingDuplicates.set(false);
        }
      });
  }

  toggleFilesList(testTaker: string, section: keyof ExpandedFilesLists): void {
    this.expandedFilesLists.update(current => {
      const sections = current.get(testTaker);
      if (!sections) return current;
      const next = new Map(current);
      next.set(testTaker, { ...sections, [section]: !sections[section] });
      return next;
    });
  }

  isFilesListExpanded(testTaker: string, section: keyof ExpandedFilesLists): boolean {
    const sections = this.expandedFilesLists().get(testTaker);
    return sections ? sections[section] : false;
  }

  protected trackByFn(index: number, item: FilteredTestTaker): string {
    return `${item.testTaker}-${item.login}-${item.mode}`;
  }

  openBookletInfo(id: string): void {
    if (!this.data.workspaceId || !id) return;
    const bookletId = id.toUpperCase();
    this.resources.booklet(this.data.workspaceId, bookletId, {
      isTestletIgnored: testlet => this.isTestletIgnored(bookletId, testlet),
      toggleTestletIgnore: testlet => this.toggleTestletIgnore(bookletId, testlet)
    });
  }

  openUnitInfo(id: string): void {
    if (this.data.workspaceId && id) this.resources.unit(this.data.workspaceId, id);
  }

  openSchemeFile(id: string): void {
    if (this.data.workspaceId && id) this.resources.scheme(this.data.workspaceId, id);
  }

  protected openDefinitionFile(ref: string): void {
    if (this.data.workspaceId && ref) this.resources.definition(this.data.workspaceId, ref);
  }

  showTestTakerXml(id: string): void {
    if (this.data.workspaceId && id) this.resources.xml(this.data.workspaceId, id);
  }

  async openMetadataFile(filename: string): Promise<void> {
    if (this.data.workspaceId && filename) await this.resources.metadata(this.data.workspaceId, filename);
  }
}
