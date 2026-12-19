import { Component, inject, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { TranslateModule } from '@ngx-translate/core';
import { MatDialogModule, MatDialogRef, MAT_DIALOG_DATA } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatTableModule } from '@angular/material/table';
import { MatIconModule } from '@angular/material/icon';
import { MatChipsModule } from '@angular/material/chips';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import { CaseSelectionMode, CoderTraining } from '../../models/coder-training.model';

interface CodingJob {
  id: number;
  name: string;
  description?: string;
  status: string;
  created_at: Date;
  coder: {
    userId: number;
    username: string;
  };
  unitsCount: number;
}

interface DialogData {
  training: CoderTraining;
  jobs: CodingJob[];
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-training-jobs-dialog',
  standalone: true,
  imports: [
    CommonModule,
    TranslateModule,
    MatDialogModule,
    MatButtonModule,
    MatTableModule,
    MatIconModule,
    MatChipsModule
  ],
  template: `
    <div class="training-jobs-dialog">
      <h2 mat-dialog-title>{{ 'coding.trainings.jobs.title' | translate }}{{ data.training.label }}</h2>

      <mat-dialog-content class="dialog-content">
        <div class="training-info">
          <p><strong>{{ 'coding.trainings.table.created' | translate }}:</strong> {{ formatDate(data.training.created_at) }}</p>
          <p><strong>{{ 'coding.trainings.table.jobs' | translate }}:</strong> {{ data.jobs.length }}</p>
          <p>
            <strong>{{ 'ui-text.coder-training.case-selection' | translate }}</strong>
            {{ getCaseSelectionModeLabel(data.training.case_selection_mode) }}
            <span class="info-subline">{{ getCaseSelectionModeDescription(data.training.case_selection_mode) }}</span>
          </p>
          <p>
            <strong>{{ 'ui-text.coder-training.case-ordering' | translate }}</strong>
            {{ getCaseOrderingModeLabel(data.training.case_ordering_mode) }}
          </p>
        </div>

        @if (data.jobs.length > 0) {
          <div class="jobs-scroll" tabindex="0" role="region" [attr.aria-label]="data.training.label">
            <table mat-table [dataSource]="data.jobs" class="jobs-table">
              <ng-container matColumnDef="name">
                <th mat-header-cell *matHeaderCellDef>{{ 'coding.jobs.table.name' | translate }}</th>
                <td mat-cell *matCellDef="let job">
                  <div class="job-name">
                    <mat-icon class="job-icon">work</mat-icon>
                    <span>{{ job.name }}</span>
                  </div>
                </td>
              </ng-container>
              <ng-container matColumnDef="coder">
                <th mat-header-cell *matHeaderCellDef>{{ 'coding.jobs.table.coder' | translate }}</th>
                <td mat-cell *matCellDef="let job">
                  <mat-chip-listbox>
                    <mat-chip>{{ job.coder.username }}</mat-chip>
                  </mat-chip-listbox>
                </td>
              </ng-container>
              <ng-container matColumnDef="status">
                <th mat-header-cell *matHeaderCellDef>{{ 'coding.jobs.table.status' | translate }}</th>
                <td mat-cell *matCellDef="let job">
                  <span [class]="getStatusClass(job.status)">{{getStatusText(job.status)}}</span>
                </td>
              </ng-container>
              <ng-container matColumnDef="unitsCount">
                <th mat-header-cell *matHeaderCellDef>{{ 'coding.jobs.table.units' | translate }}</th>
                <td mat-cell *matCellDef="let job">
                  <mat-chip-listbox>
                    <mat-chip>{{ job.unitsCount }}</mat-chip>
                  </mat-chip-listbox>
                </td>
              </ng-container>
              <ng-container matColumnDef="created_at">
                <th mat-header-cell *matHeaderCellDef>{{ 'common.created' | translate }}</th>
                <td mat-cell *matCellDef="let job">{{ formatDate(job.created_at) }}</td>
              </ng-container>
              <tr mat-header-row *matHeaderRowDef="displayedColumns"></tr>
              <tr mat-row *matRowDef="let row; columns: displayedColumns;"></tr>
            </table>
          </div>
        }

        @if (data.jobs.length === 0) {
          <div class="no-jobs">
            <mat-icon>info</mat-icon>
            <p>{{ 'coding.trainings.jobs.empty' | translate }}</p>
          </div>
        }
      </mat-dialog-content>

      <mat-dialog-actions align="end">
        <button mat-button (click)="close()">{{ 'common.close' | translate }}</button>
      </mat-dialog-actions>
    </div>
    `,
  styles: [`
    .training-jobs-dialog {
      .dialog-content {
        min-width: 0;
      }

      .training-info {
        margin-bottom: var(--space-roomy);
        padding: var(--space-md);
        background-color: var(--ui-canvas);
        border-radius: var(--radius-sm);

        p {
          margin: var(--space-xs) 0;

          strong {
            color: var(--ui-muted);
          }
        }

        .info-subline {
          display: block;
          margin-top: var(--space-2xs);
          color: var(--ui-subtle);
          font-size: var(--type-caption);
        }
      }

      .jobs-scroll {
        overflow-x: auto;
      }

      .jobs-table {
        width: 100%;

        .job-name {
          display: flex;
          align-items: center;
          gap: var(--space-sm);

          .job-icon {
            font-size: var(--type-heading);
            color: var(--ui-muted);
          }
        }
      }

      .no-jobs {
        text-align: center;
        padding: var(--space-2xl);
        color: var(--ui-muted);

        mat-icon {
          font-size: var(--type-icon-xl);
          width: 48px;
          height: 48px;
          margin-bottom: var(--space-md);
        }
      }
    }

    .status-active {
      color: var(--ui-success);
      font-weight: 500;
      padding: var(--space-xs) var(--space-sm);
      border-radius: var(--radius-sm);
      background-color: color-mix(in srgb, var(--ui-success-accent) 10%, transparent);
    }

    .status-completed {
      color: var(--ui-info);
      font-weight: 500;
      padding: var(--space-xs) var(--space-sm);
      border-radius: var(--radius-sm);
      background-color: color-mix(in srgb, var(--ui-info-accent) 10%, transparent);
    }

    .status-pending {
      color: var(--ui-warning);
      font-weight: 500;
      padding: var(--space-xs) var(--space-sm);
      border-radius: var(--radius-sm);
      background-color: color-mix(in srgb, var(--ui-warning-accent) 10%, transparent);
    }

    .status-paused {
      background-color: color-mix(in srgb, var(--ui-purple-accent) 10%, transparent);
      color: var(--ui-purple);
      border: 1px solid color-mix(in srgb, var(--ui-purple-accent) 20%, transparent);
    }
  `]
})
export class TrainingJobsDialogComponent {
  private readonly uiTranslate = injectUiTranslator();

  private dialogRef = inject(MatDialogRef<TrainingJobsDialogComponent>);
  protected data: DialogData = inject(MAT_DIALOG_DATA);

  protected displayedColumns: string[] = ['name', 'coder', 'status', 'unitsCount', 'created_at'];

  protected close(): void {
    this.dialogRef.close();
  }

  protected formatDate(date: Date): string {
    const d = new Date(date);
    return `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  }

  protected getStatusClass(status: string): string {
    switch (status) {
      case 'active':
        return 'status-active';
      case 'completed':
        return 'status-completed';
      case 'pending':
        return 'status-pending';
      case 'paused':
        return 'status-paused';
      default:
        return '';
    }
  }

  protected getStatusText(status: string): string {
    switch (status) {
      case 'active':
        return 'Aktiv';
      case 'completed':
        return this.uiTranslate('status-completed');
      case 'pending':
        return this.uiTranslate('status-pending');
      case 'paused':
        return 'Pausiert';
      default:
        return status;
    }
  }

  protected getCaseSelectionModeLabel(mode?: CaseSelectionMode | null): string {
    switch (mode || 'oldest_first') {
      case 'oldest_first':
        return this.uiTranslate('ui-text.coder-training.oldest-first');
      case 'newest_first':
        return this.uiTranslate('ui-text.coder-training.newest-first');
      case 'random':
        return this.uiTranslate('ui-text.coder-training.random-cases');
      case 'random_per_testgroup':
        return this.uiTranslate('ui-text.coder-training.random-per-group');
      case 'random_testgroups':
        return this.uiTranslate('ui-text.coder-training.random-groups');
      default:
        return this.uiTranslate('ui-text.coder-training.oldest-first');
    }
  }

  protected getCaseSelectionModeDescription(mode?: CaseSelectionMode | null): string {
    switch (mode || 'oldest_first') {
      case 'oldest_first':
        return this.uiTranslate('ui-text.training-jobs-dialog.oldest-first-description');
      case 'newest_first':
        return this.uiTranslate('ui-text.training-jobs-dialog.newest-first-description');
      case 'random':
        return this.uiTranslate('ui-text.training-jobs-dialog.random-cases-description');
      case 'random_per_testgroup':
        return this.uiTranslate('ui-text.training-jobs-dialog.random-per-group-description');
      case 'random_testgroups':
        return this.uiTranslate('ui-text.training-jobs-dialog.random-groups-description');
      default:
        return this.uiTranslate('ui-text.training-jobs-dialog.oldest-first-description');
    }
  }

  protected getCaseOrderingModeLabel(mode?: 'continuous' | 'alternating' | null): string {
    return mode === 'alternating' ? 'Abwechselnd' : 'Fortlaufend';
  }
}
