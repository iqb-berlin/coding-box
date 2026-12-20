import { TranslateModule } from '@ngx-translate/core';
import {
  Component, OnInit, OnDestroy, ChangeDetectionStrategy, DestroyRef, inject
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef
} from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';

import { MatIconModule } from '@angular/material/icon';
import { MatExpansionModule } from '@angular/material/expansion';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { Subscription } from 'rxjs';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import { AppService } from '../../../core/services/app.service';
import { ValidationTaskStateService } from '../../../shared/services/validation/validation-task-state.service';
import { ContentDialogComponent } from '../../../shared/dialogs/content-dialog/content-dialog.component';
import { FileService } from '../../../shared/services/file/file.service';

// Import panel components
import {
  TestTakersValidationPanelComponent,
  VariablesValidationPanelComponent,
  VariableTypesValidationPanelComponent,
  ResponseStatusValidationPanelComponent,
  GroupResponsesValidationPanelComponent,
  DuplicateResponsesValidationPanelComponent
} from './panels';

// Import shared components
import { ValidationResultBannerComponent, OverallValidationStatus } from './shared';
import { ValidationBatchRunnerService } from '../../../shared/services/validation/validation-batch-runner.service';

/**
 * Validation Dialog Component
 *
 * Coordinates validation of response data across multiple validation types.
 * Each validation type is handled by a dedicated panel component.
 *
 * @example
 * this.dialog.open(ValidationDialogComponent, {
 *   data: { autoStart: true },
 *   width: '90vw',
 *   maxWidth: '1200px'
 * });
 */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-validation-dialog',
  templateUrl: './validation-dialog.component.html',
  standalone: true,
  imports: [TranslateModule,
    MatDialogModule,
    MatButtonModule,
    MatIconModule,
    MatExpansionModule,
    MatSnackBarModule,
    ValidationResultBannerComponent,
    TestTakersValidationPanelComponent,
    VariablesValidationPanelComponent,
    VariableTypesValidationPanelComponent,
    ResponseStatusValidationPanelComponent,
    GroupResponsesValidationPanelComponent,
    DuplicateResponsesValidationPanelComponent
  ],
  styles: [`
    .actions-container {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-sm);
      margin-bottom: var(--space-md);
    }

    .info-banner {
      display: flex;
      align-items: flex-start;
      padding: var(--space-sm) var(--space-md);
      margin: var(--space-sm-plus) 0;
      border-radius: var(--radius-sm);
      background-color: color-mix(in srgb, var(--ui-info-accent) 10%, transparent);
      color: var(--ui-info);
      border: 1px solid var(--ui-info-accent);
    }

    .info-banner mat-icon {
      margin-right: var(--space-sm);
      flex-shrink: 0;
    }

    .info-banner span {
      flex: 1;
    }
  `]
})
export class ValidationDialogComponent implements OnInit, OnDestroy {
  private readonly uiTranslate = injectUiTranslator();

  data = inject<{
    autoStart?: boolean;
  }>(MAT_DIALOG_DATA);

  private dialogRef = inject<MatDialogRef<ValidationDialogComponent>>(MatDialogRef);
  private dialog = inject(MatDialog);
  private appService = inject(AppService);
  private validationTaskStateService = inject(ValidationTaskStateService);
  private batchRunnerService = inject(ValidationBatchRunnerService);
  private fileService = inject(FileService);
  private snackBar = inject(MatSnackBar);

  private readonly destroyRef = inject(DestroyRef);

  private subscriptions: Subscription[] = [];

  ngOnInit(): void {
    // Auto-start functionality
    if (this.data?.autoStart) {
      this.startAllValidations();
    }
  }

  ngOnDestroy(): void {
    this.subscriptions.forEach(sub => sub.unsubscribe());
  }

  /**
   * Close the dialog
   */
  close(): void {
    this.dialogRef.close();
  }

  /**
   * Check if any validation is currently running
   */
  protected isAnyValidationRunning(): boolean {
    const workspaceId = this.appService.selectedWorkspaceId;
    const taskIds = this.validationTaskStateService.getAllTaskIds(workspaceId);
    return Object.values(taskIds).some(id => id !== null && id !== undefined);
  }

  /**
   * Show unit XML file in a dialog
   */
  showUnitXml(fileName: string): void {
    const workspaceId = this.appService.selectedWorkspaceId;

    const subscription = this.fileService.getUnitContentXml(workspaceId, fileName).pipe(takeUntilDestroyed(this.destroyRef)).subscribe(xmlContent => {
      if (!xmlContent) {
        this.snackBar.open(
          this.uiTranslate('ui-text.validation-dialog.unit-xml-load-failed', { fileName: fileName }),
          this.uiTranslate('deferred-view.close'),
          { duration: 5000 }
        );
        return;
      }
      this.dialog.open(ContentDialogComponent, {
        width: '80vw',
        maxWidth: '1000px',
        height: '80vh',
        data: {
          title: this.uiTranslate('ui-text.validation-dialog.unit-xml', { fileName: fileName }),
          content: xmlContent,
          isXml: true
        }
      });
    });
    this.subscriptions.push(subscription);
  }

  /**
   * Get overall validation status
   */
  getOverallStatus(): OverallValidationStatus {
    const workspaceId = this.appService.selectedWorkspaceId;
    const taskIds = this.validationTaskStateService.getAllTaskIds(workspaceId);
    const results = this.validationTaskStateService.getAllValidationResults(workspaceId);

    // Check if any validation is running
    const isRunning = Object.values(taskIds).some(id => id !== null && id !== undefined);
    if (isRunning) {
      return 'running';
    }

    // Check if any validation has results
    const hasResults = Object.values(results).some(result => result !== null && result !== undefined);
    if (!hasResults) {
      return 'not-run';
    }

    // Check for failures
    const hasFailures = Object.values(results).some(result => result.status === 'failed');
    if (hasFailures) {
      return 'failed';
    }

    if (!this.validationTaskStateService.hasCompleteValidationResults(workspaceId)) {
      return 'partial';
    }

    return 'success';
  }

  /**
   * Get overall headline text
   */
  protected getOverallHeadline(): string {
    const status = this.getOverallStatus();
    switch (status) {
      case 'running':
        return this.uiTranslate('ui-text.validation-dialog.running');
      case 'failed':
        return this.uiTranslate('ui-text.validation-dialog.some-failed');
      case 'success':
        return this.uiTranslate('ui-text.validation-dialog.all-passed');
      case 'partial':
        return this.uiTranslate('ui-text.validation-dialog.some-passed');
      default:
        return this.uiTranslate('ui-text.validation-dialog.ready');
    }
  }

  /**
   * Get overall subline text
   */
  protected getOverallSubline(): string {
    const status = this.getOverallStatus();
    if (status === 'running') {
      return this.uiTranslate('ui-text.validation-dialog.wait-for-validation');
    }
    if (status === 'failed') {
      return this.uiTranslate('ui-text.validation-dialog.errors-found');
    }
    if (status === 'success') {
      return this.uiTranslate('ui-text.validation-dialog.all-data-valid');
    }
    if (status === 'partial') {
      return this.uiTranslate('ui-text.validation-dialog.partial-results');
    }
    return this.uiTranslate('ui-text.validation-dialog.start-hint');
  }

  /**
   * Get recommended next step
   */
  protected getRecommendedNextStep(): string {
    const status = this.getOverallStatus();
    if (status === 'failed') {
      return this.uiTranslate('ui-text.validation-dialog.correct-and-rerun-hint');
    }
    if (status === 'success') {
      return this.uiTranslate('ui-text.validation-dialog.close-hint');
    }
    if (status === 'partial') {
      return this.uiTranslate('ui-text.validation-dialog.run-remaining-hint');
    }
    return '';
  }

  /**
   * Start all validations using the batch runner
   */
  startAllValidations(): void {
    if (this.isAnyValidationRunning()) {
      return;
    }
    const workspaceId = this.appService.selectedWorkspaceId;
    this.batchRunnerService.startBatch(workspaceId, { force: true });
  }
}
