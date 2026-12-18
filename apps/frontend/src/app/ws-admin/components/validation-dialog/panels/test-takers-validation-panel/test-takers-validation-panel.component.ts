import { TranslateModule } from '@ngx-translate/core';
import {
  Component, OnInit, OnDestroy, signal, computed, input, output, viewChild, effect, ChangeDetectionStrategy, inject
} from '@angular/core';

import { MatExpansionModule } from '@angular/material/expansion';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTableModule, MatTableDataSource } from '@angular/material/table';
import { MatPaginator, MatPaginatorModule } from '@angular/material/paginator';
import { MatIconModule } from '@angular/material/icon';
import { Subscription } from 'rxjs';
import { ProgressComponent } from '../../../../../shared/components/progress/progress.component';
import { injectUiTranslator } from '../../../../../shared/utils/ui-translator';
import {
  ValidationPanelHeaderComponent,
  ValidationStatus,
  ValidationGuidanceComponent
} from '../../shared';
import {
  TestTakersValidationDto,
  MissingPersonDto
} from '../../../../../../../../../api-dto/files/testtakers-validation.dto';
import { TestTakersValidationService } from '../../../../services/validation';
import { ValidationTaskDto } from '../../../../../models/validation-task.dto';
import { buildCsv, downloadCsvFile } from '../../shared/validation-export.util';

/**
 * Panel component for test takers validation.
 * Displays validation results and allows users to check if all test persons
 * exist in TestTakers XML files.
 */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-test-takers-validation-panel',
  standalone: true,
  imports: [TranslateModule,
    MatExpansionModule,
    MatButtonModule,
    MatProgressSpinnerModule,
    ProgressComponent,
    MatTableModule,
    MatPaginatorModule,
    MatIconModule,
    ValidationPanelHeaderComponent,
    ValidationGuidanceComponent
  ],
  templateUrl: './test-takers-validation-panel.component.html',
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
export class TestTakersValidationPanelComponent implements OnInit, OnDestroy {
  private readonly uiTranslate = injectUiTranslator();

  private testTakersValidationService = inject(TestTakersValidationService);

  readonly paginator = viewChild(MatPaginator);
  private readonly synchronizePaginator = effect(() => {
    this.paginatedMissingPersons.paginator = this.paginator() ?? null;
  });

  readonly disabled = input(false);
  readonly validate = output<void>();

  protected readonly isRunning = signal(false);
  readonly wasRun = signal(false);
  protected readonly isLoadingPage = signal(false);
  protected readonly isExporting = signal(false);
  readonly result = signal<TestTakersValidationDto | null>(null);
  protected readonly errorMessage = signal<string | null>(null);
  readonly expandedPanel = signal(false);
  protected paginatedMissingPersons = new MatTableDataSource<MissingPersonDto>([]);
  protected displayedColumns = ['group', 'login', 'code', 'reason'];
  protected readonly activeTask = signal<ValidationTaskDto | null>(null);

  private subscription?: Subscription;
  private stateSubscription?: Subscription;
  private taskSubscription?: Subscription;

  ngOnInit(): void {
    // Load cached result if available
    const cachedResult =
      this.testTakersValidationService.observeValidationResult();

    this.stateSubscription = cachedResult.subscribe(result => {
      if (result && !this.isRunning()) {
        this.wasRun.set(true);
        const details = result.details as Record<string, unknown>;
        if (result.status === 'failed' && details?.error) {
          this.errorMessage.set(details.error as string);
          this.result.set(null);
        } else {
          this.errorMessage.set(null);
          this.result.set(result.details as TestTakersValidationDto);
          this.updatePaginatedMissingPersons();
        }
      }
    });

    // Observe active task
    this.taskSubscription = this.testTakersValidationService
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

  get status(): ValidationStatus {
    return this.testTakersValidationService.getValidationStatus();
  }

  protected readonly errorCount = computed(() => {
    const result = this.result();
    return result?.testTakersFound ? result.missingPersons.length : undefined;
  });

  onValidate(): void {
    if (this.isRunning() || this.disabled()) {
      return;
    }

    this.isRunning.set(true);
    this.subscription = this.testTakersValidationService.validate().subscribe({
      next: result => {
        this.result.set(result);
        this.wasRun.set(true);
        this.isRunning.set(false);
        this.updatePaginatedMissingPersons();
      },
      error: () => {
        this.isRunning.set(false);
      }
    });

    this.validate.emit();
  }

  toggleExpansion(): void {
    this.expandedPanel.set(!this.expandedPanel());
  }

  private updatePaginatedMissingPersons(): void {
    const resultSnapshot = this.result();

    if (resultSnapshot?.missingPersons) {
      this.paginatedMissingPersons.data = resultSnapshot.missingPersons;
      this.paginatedMissingPersons.paginator = this.paginator() ?? null;
    }
  }

  protected exportCsv(): void {
    const resultSnapshot = this.result();

    if (this.isExporting() || !resultSnapshot) {
      return;
    }

    this.isExporting.set(true);
    const csvContent = buildCsv(resultSnapshot.missingPersons || [], [
      { header: this.uiTranslate('test-results-search.search-field.group'), value: row => row.group },
      { header: 'Login', value: row => row.login },
      { header: 'Code', value: row => row.code },
      { header: 'Grund', value: row => row.reason }
    ]);

    downloadCsvFile('validierung-testpersonen.csv', csvContent);
    this.isExporting.set(false);
  }
}
