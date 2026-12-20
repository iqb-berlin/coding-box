import { TranslateModule } from '@ngx-translate/core';
import {
  Component, OnInit, OnDestroy, signal, computed, input, output, ChangeDetectionStrategy, inject
} from '@angular/core';

import { MatExpansionModule } from '@angular/material/expansion';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTableModule, MatTableDataSource } from '@angular/material/table';
import { MatPaginatorModule, PageEvent } from '@angular/material/paginator';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { Subscription } from 'rxjs';
import { ProgressComponent } from '../../../../../shared/components/progress/progress.component';
import { injectUiTranslator } from '../../../../../shared/utils/ui-translator';
import { ValidationTaskDto } from '../../../../../models/validation-task.dto';
import {
  ValidationPanelHeaderComponent,
  ValidationStatus,
  ValidationGuidanceComponent
} from '../../shared';
import { GroupResponsesValidationService } from '../../../../services/validation';
import { buildCsv, downloadCsvFile } from '../../shared/validation-export.util';

interface GroupResponsesValidationResult {
  testTakersFound: boolean;
  groupsWithResponses: { group: string; hasResponse: boolean }[];
  allGroupsHaveResponses: boolean;
  total: number;
  totalGroupsWithoutResponses: number;
  page: number;
  limit: number;
}

/**
 * Panel component for group responses validation.
 * Displays validation results showing which test person groups have responses.
 */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-group-responses-validation-panel',
  standalone: true,
  imports: [TranslateModule,
    MatExpansionModule,
    MatButtonModule,
    MatProgressSpinnerModule,
    ProgressComponent,
    MatTableModule,
    MatPaginatorModule,
    MatIconModule,
    MatSnackBarModule,
    ValidationPanelHeaderComponent,
    ValidationGuidanceComponent
  ],
  templateUrl: './group-responses-validation-panel.component.html',
  styles: [
    `
      .validation-result {
        display: flex;
        align-items: center;
        margin: var(--space-sm-plus) 0;
        padding: var(--space-sm) var(--space-md);
        border-radius: var(--radius-sm);
        font-weight: 500;
      }

      .validation-success {
        background-color: color-mix(in srgb, var(--ui-success-accent) 10%, transparent);
        color: var(--ui-success);
        border: 1px solid var(--ui-success-accent);
      }

      .validation-error {
        background-color: color-mix(in srgb, var(--ui-error-accent) 10%, transparent);
        color: var(--ui-error);
        border: 1px solid var(--ui-error-accent);
      }

      .validation-result mat-icon {
        margin-right: var(--space-sm);
      }

      .loading-container {
        display: flex;
        align-items: center;
        margin: var(--space-sm-plus) 0;
      }

      .loading-text {
        margin-left: var(--space-sm);
      }

      .actions-container {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-sm);
        margin-bottom: var(--space-md);
      }

      .validation-actions {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-sm);
        align-items: center;
      }

      table {
        width: 100%;
      }

      .validation-panel-content {
        position: relative;
      }

      .loading-fade {
        opacity: 0.6;
        pointer-events: none;
      }

      .loading-progress {
        position: absolute;
        top: 0;
        left: 0;
        right: 0;
        z-index: 10;
      }
    `
  ]
})
export class GroupResponsesValidationPanelComponent
implements OnInit, OnDestroy {
  private readonly uiTranslate = injectUiTranslator();

  private groupResponsesValidationService = inject(GroupResponsesValidationService);
  private snackBar = inject(MatSnackBar);

  readonly disabled = input(false);
  readonly validate = output<void>();

  protected readonly isRunning = signal(false);
  readonly wasRun = signal(false);
  protected readonly isLoadingPage = signal(false);
  protected readonly isExporting = signal(false);
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly result = signal<GroupResponsesValidationResult | null>(null);
  protected readonly expandedPanel = signal(false);
  protected paginatedGroupResponses = new MatTableDataSource<{
    group: string;
    hasResponse: boolean;
  }>([]);

  protected displayedColumns = ['group', 'status'];

  // Pagination state
  protected readonly totalItems = signal(0);
  protected readonly pageSize = signal(10);
  protected readonly currentPage = signal(1);
  protected readonly activeTask = signal<ValidationTaskDto | null>(null);

  private subscription?: Subscription;
  private stateSubscription?: Subscription;
  private taskSubscription?: Subscription;

  ngOnInit(): void {
    const cachedResult =
      this.groupResponsesValidationService.observeValidationResult();

    this.stateSubscription = cachedResult.subscribe(result => {
      if (result && !this.isRunning()) {
        this.wasRun.set(true);
        const details = result.details as Record<string, unknown>;
        if (result.status === 'failed' && details?.error) {
          this.errorMessage.set(details.error as string);
          this.result.set(null);
        } else if (result.details) {
          this.errorMessage.set(null);
          const groupResult = result.details as GroupResponsesValidationResult;
          this.result.set(groupResult);
          this.totalItems.set(groupResult.total || 0);
          this.currentPage.set(groupResult.page || 1);
          this.pageSize.set(groupResult.limit || 10);
          this.updatePaginatedGroupResponses();
        }
      }
    });

    // Observe active task
    this.taskSubscription = this.groupResponsesValidationService
      .observeValidationTask()
      .subscribe(task => {
        this.activeTask.set(task);
        this.isRunning.set(!!task);
      });
  }

  ngOnDestroy(): void {
    this.subscription?.unsubscribe();
    this.stateSubscription?.unsubscribe();
    this.taskSubscription?.unsubscribe();
  }

  protected get status(): ValidationStatus {
    return this.groupResponsesValidationService.getValidationStatus();
  }

  protected readonly errorCount = computed<number>(() => this.result()?.totalGroupsWithoutResponses || 0);

  protected onValidate(): void {
    if (this.isRunning() || this.disabled()) {
      return;
    }

    this.isRunning.set(true);
    this.subscription = this.groupResponsesValidationService
      .validate(this.currentPage(), this.pageSize())
      .subscribe({
        next: result => {
          this.result.set(result);
          this.totalItems.set(result.total || 0);
          this.currentPage.set(result.page || 1);
          this.pageSize.set(result.limit || 10);
          this.wasRun.set(true);
          this.isRunning.set(false);
          this.updatePaginatedGroupResponses();
        },
        error: () => {
          this.isRunning.set(false);
          this.snackBar.open(this.uiTranslate('coding-management-manual.errors.validation-failed'), this.uiTranslate('deferred-view.close'), {
            duration: 5000
          });
        }
      });

    this.validate.emit();
  }

  protected onPageChange(event: PageEvent): void {
    this.currentPage.set(event.pageIndex + 1);
    this.pageSize.set(event.pageSize);
    this.isLoadingPage.set(true);
    this.subscription?.unsubscribe();
    this.subscription = this.groupResponsesValidationService
      .fetchPage(this.currentPage(), this.pageSize())
      .subscribe({
        next: result => {
          this.result.set(result);
          this.totalItems.set(result.total || 0);
          this.currentPage.set(result.page || 1);
          this.pageSize.set(result.limit || 10);
          this.updatePaginatedGroupResponses();
          this.isLoadingPage.set(false);
        },
        error: () => {
          this.isLoadingPage.set(false);

          this.snackBar.open(this.uiTranslate('ui-text.duplicate-responses-validation-panel.page-load-failed'), this.uiTranslate('deferred-view.close'), {
            duration: 5000
          });
        }
      });
  }

  protected toggleExpansion(): void {
    this.expandedPanel.set(!this.expandedPanel());
  }

  private updatePaginatedGroupResponses(): void {
    const resultValue = this.result();

    if (resultValue?.groupsWithResponses) {
      this.paginatedGroupResponses.data = resultValue.groupsWithResponses;
    }
  }

  protected exportCsv(): void {
    if (this.isExporting()) {
      return;
    }

    this.isExporting.set(true);
    this.subscription?.unsubscribe();
    this.subscription = this.groupResponsesValidationService
      .fetchPage(1, Number.MAX_SAFE_INTEGER)
      .subscribe({
        next: result => {
          const groupsWithoutResponses = result.groupsWithResponses
            .filter(groupResponse => !groupResponse.hasResponse);

          const csvContent = buildCsv(groupsWithoutResponses, [
            { header: this.uiTranslate('test-results-search.search-field.group'), value: row => row.group },
            {
              header: this.uiTranslate('ui-text.group-responses-validation-panel.has-response'),
              value: row => (row.hasResponse ? this.uiTranslate('process-overview.values.yes') : this.uiTranslate('process-overview.values.no'))
            }
          ]);

          downloadCsvFile('validierung-gruppenantworten.csv', csvContent);
          this.snackBar.open(this.uiTranslate('ui-text.duplicate-responses-validation-panel.export-success'), 'OK', {
            duration: 3000
          });
          this.isExporting.set(false);
        },
        error: () => {
          this.isExporting.set(false);

          this.snackBar.open(this.uiTranslate('ui-text.duplicate-responses-validation-panel.export-failed'), this.uiTranslate('deferred-view.close'), {
            duration: 5000
          });
        }
      });
  }
}
