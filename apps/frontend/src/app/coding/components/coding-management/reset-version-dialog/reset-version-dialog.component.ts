import {
  Component, ChangeDetectionStrategy, computed, effect, inject, signal
} from '@angular/core';
import { FormsModule } from '@angular/forms';

import {
  MatDialog, MatDialogModule, MAT_DIALOG_DATA, MatDialogRef
} from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatDividerModule } from '@angular/material/divider';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatRadioModule } from '@angular/material/radio';
import { TranslateModule } from '@ngx-translate/core';
import { DecimalPipe } from '@angular/common';
import { ResetUnitPickerComponent } from './reset-unit-picker.component';
import { ResetFilterDetailsDialogComponent } from './reset-filter-details-dialog.component';
import { ResetCodingPreviewState } from './reset-coding-preview-state.service';
import { ResetCodingPreviewComponent } from './reset-coding-preview.component';
import { ResetCodingScope } from '../../../../../../../../api-dto/coding/reset-coding-preview.dto';

export interface ResetVersionDialogData {
  workspaceId: number;
  version: 'v1' | 'v2' | 'v3';
  versionLabel: string;
  affectedCount?: number;
  cascadeVersions?: string[];
}

export interface ResetVersionDialogResult {
  unitFilters: string[];
  variableFilters: string[];
}

export function createResetVersionDialogData(workspaceId: number, version: ResetVersionDialogData['version']): ResetVersionDialogData {
  return {
    workspaceId,
    version,
    versionLabel: {
      v1: 'coding-management.statistics.first-autocode-run',
      v2: 'coding-management.statistics.manual-coding-run',
      v3: 'coding-management.statistics.second-autocode-run'
    }[version],
    cascadeVersions: { v1: ['v2', 'v3'], v2: ['v3'], v3: [] }[version]
  };
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-reset-version-dialog',
  standalone: true,
  providers: [ResetCodingPreviewState],
  imports: [
    DecimalPipe,
    ResetCodingPreviewComponent,
    MatDialogModule,
    MatButtonModule,
    MatIconModule,
    MatDividerModule,
    FormsModule,
    MatFormFieldModule,
    MatInputModule,
    MatRadioModule,
    ResetUnitPickerComponent,
    TranslateModule
  ],
  template: `
    <div class="reset-dialog-container">
      <div class="dialog-header">
        <mat-icon class="warning-icon">warning</mat-icon>
        <h2 class="dialog-title">{{ 'coding-management.reset-dialog.title' | translate }}</h2>
      </div>

      <mat-divider></mat-divider>

      <div class="dialog-content">
        <p class="warning-text">
          {{ 'coding-management.reset-dialog.warning-message' | translate }}
        </p>

        <div class="version-info">
          <p class="version-label">{{ 'coding-management.reset-dialog.version-to-reset' | translate }}</p>
          <p class="version-value">{{ versionLabel | translate }}</p>
        </div>

        <mat-radio-group
          [ngModel]="scope()"
          (ngModelChange)="scope.set($event)"
          [attr.aria-label]="'coding-management.reset-dialog.scope-label' | translate"
          class="scope-selection"
        >
          <mat-radio-button value="global">
            {{ 'coding-management.reset-dialog.scope-global' | translate }}
          </mat-radio-button>
          <mat-radio-button value="filtered">
            {{ 'coding-management.reset-dialog.scope-filtered' | translate }}
          </mat-radio-button>
        </mat-radio-group>

        @if (scope() === 'filtered') {
          <div class="filter-fields">
            <p>{{ 'coding-management.reset-dialog.filter-help' | translate }}</p>
            <coding-box-reset-unit-picker [workspaceId]="data.workspaceId" [unitFilters]="unitFilters()" [(pickedUnits)]="pickedUnits" />
            <mat-form-field appearance="outline" subscriptSizing="dynamic">
              <mat-label>{{ 'ui-text.reset-version-dialog.enter-units' | translate }}</mat-label>
              <textarea matInput rows="2" data-cy="reset-unit-filters"
                [ngModel]="unitInput()" (ngModelChange)="unitInput.set($event)"
                [placeholder]="'coding-management.reset-dialog.units-placeholder' | translate"></textarea>
              <mat-hint>{{ 'ui-text.reset-version-dialog.units-hint' | translate }}</mat-hint>
            </mat-form-field>
            <mat-form-field appearance="outline">
              <mat-label>{{ 'coding-management.reset-dialog.variables-label' | translate }}</mat-label>
              <textarea matInput rows="2" data-cy="reset-variable-filters"
                [ngModel]="variableInput()" (ngModelChange)="variableInput.set($event)"></textarea>
            </mat-form-field>
            <p>{{ 'coding-management.reset-dialog.filter-combination' | translate }}</p>
          </div>
        }

        <coding-box-reset-coding-preview></coding-box-reset-coding-preview>

        <div class="result-impact-info">
          <p class="info-heading">
            <mat-icon class="info-icon">rule</mat-icon>
            {{ 'coding-management.reset-dialog.result-impact-title' | translate }}
          </p>
          <p class="info-text">
            {{ resultImpactKey | translate }}
          </p>
          <p class="technical-fields">
            {{ 'coding-management.reset-dialog.technical-fields' | translate }}
            @for (version of resetVersions; track version) {
              <span class="field-group">
                <code>status_{{ version }}</code>,
                <code>code_{{ version }}</code>,
                <code>score_{{ version }}</code>
              </span>
            }
          </p>
        </div>

        @if (cascadeVersions && cascadeVersions.length > 0) {
          <div class="cascade-info">
            <p class="cascade-warning">
              <mat-icon class="info-icon">info</mat-icon>
              {{ 'coding-management.reset-dialog.cascade-warning' | translate }}
            </p>
            <p class="cascade-versions">
              {{ cascadeImpactKey | translate }}
            </p>
            <p class="cascade-explanation">
              {{ 'coding-management.reset-dialog.cascade-explanation' | translate }}
            </p>
          </div>
        }

        <div class="job-preservation-info">
          <p class="info-heading">
            <mat-icon class="info-icon">work_history</mat-icon>
            {{ 'coding-management.reset-dialog.jobs-preserved-title' | translate }}
          </p>
          <p class="info-text">
            {{ 'coding-management.reset-dialog.jobs-preserved-text' | translate }}
          </p>
        </div>

        <p class="irreversible-warning">
          <mat-icon class="danger-icon">error</mat-icon>
          {{ 'coding-management.reset-dialog.irreversible-warning' | translate }}
        </p>
      </div>

      <mat-divider></mat-divider>

      <div class="confirmation-footer">
        <div class="scope-summary" aria-live="polite">
          @if (scope() === 'global') {
            <strong>{{ 'coding-management.reset-dialog.confirmation-global' | translate }}</strong>
          } @else if (hasValidScope()) {
            <strong>{{ 'coding-management.reset-dialog.confirmation-filtered' | translate }}</strong>
            @let unitsText = 'coding-management.reset-dialog.summary-units' | translate: {
              units: unitFilters().length ? unitFilters().join(', ') : ('coding-management.reset-dialog.all-units' | translate)
            };
            @let variablesText = 'coding-management.reset-dialog.summary-variables' | translate: {
              variables: variableFilters().length ? variableFilters().join(', ') : ('coding-management.reset-dialog.all-variables' | translate)
            };
            @if (compactFilterSummary()) {
              <p class="scope-filter-line">
                @if (unitFilters().length) {
                  {{ 'ui-text.reset-version-dialog.selected-units' | translate: { count: unitFilters().length } }}
                } @else {
                  {{ unitsText }}
                }
              </p>
              <p class="scope-filter-line">
                @if (variableFilters().length) {
                  {{ 'ui-text.reset-version-dialog.selected-variables' | translate: { count: variableFilters().length } }}
                } @else {
                  {{ variablesText }}
                }
              </p>
              <button mat-button class="filter-details-button" (click)="showFilterDetails()">
                {{ 'ui-text.reset-version-dialog.show-all-filters' | translate }}
              </button>
            } @else {
              <p class="scope-filter-line">{{ unitsText }}</p>
              <p class="scope-filter-line">{{ variablesText }}</p>
            }
          } @else {
            <strong>{{ 'coding-management.reset-dialog.filter-required' | translate }}</strong>
          }
          <p class="confirmation-cascade">
            {{ confirmationImpactKey | translate }}
          </p>
          <p class="confirmation-count" aria-live="polite">
            @if (preview.matches(data.workspaceId, previewScope()) && preview.result()?.status === 'valid') {
              {{ 'ui-text.reset-version-dialog.affected-responses' | translate: { count: preview.result()?.affectedResponseCount | number } }}
            } @else {
              {{ 'ui-text.reset-version-dialog.preview-required' | translate }}
            }
          </p>
        </div>

        <div class="dialog-actions">
          <button
            mat-raised-button
            (click)="onCancel()"
            class="cancel-button"
          >
            <mat-icon>cancel</mat-icon>
            {{ 'coding-management.reset-dialog.cancel-button' | translate }}
          </button>
          <button
            mat-raised-button
            color="warn"
            (click)="onConfirm()"
            [disabled]="!canConfirm()"
            class="confirm-button"
          >
            <mat-icon>restart_alt</mat-icon>
            @if (scope() === 'global') {
              {{ 'coding-management.reset-dialog.confirm-global' | translate }}
            } @else {
              {{ 'coding-management.reset-dialog.confirm-filtered' | translate }}
            }
          </button>
        </div>
      </div>
    </div>
  `,
  styles: [`
    .reset-dialog-container {
      display: flex;
      flex-direction: column;
      gap: 0;
      min-width: 0;
      max-height: 90vh;
      overflow: hidden;
    }

    .dialog-header {
      display: flex;
      flex-shrink: 0;
      align-items: center;
      gap: var(--space-compact);
      padding: var(--space-lg) var(--space-lg) var(--space-md) var(--space-lg);
      background: linear-gradient(135deg, var(--ui-warning-tint) 0%, var(--ui-warning-line) 100%);

      .warning-icon {
        font-size: var(--type-hero);
        width: 32px;
        height: 32px;
        color: var(--ui-warning);
      }

      .dialog-title {
        margin: 0;
        font-size: var(--type-heading);
        font-weight: 500;
        color: var(--ui-warning);
      }
    }

    .dialog-content {
      overflow-y: auto;
      min-height: 0;
      padding: var(--space-lg);
      display: flex;
      flex-direction: column;
      gap: var(--space-md);

      .scope-selection,
      .filter-fields {
        display: flex;
        flex-direction: column;
        gap: var(--space-sm);
        min-width: 0;
      }

      .filter-fields mat-form-field {
        width: 100%;
        min-width: 0;
      }

      .warning-text {
        margin: 0;
        font-size: var(--type-label);
        line-height: 1.6;
        color: var(--ui-ink);
      }

      .version-info {
        background-color: var(--ui-canvas);
        padding: var(--space-compact) var(--space-md);
        border-radius: var(--radius-sm);
        border-left: 4px solid var(--ui-warning-accent);

        .version-label {
          margin: 0 0 var(--space-xs) 0;
          font-size: var(--type-caption);
          font-weight: 500;
          color: var(--ui-subtle);
          text-transform: uppercase;
          letter-spacing: 0.5px;
        }

        .version-value {
          margin: 0;
          font-size: var(--type-body);
          font-weight: 500;
          color: var(--ui-warning);
        }
      }

      .cascade-info {
        background-color: var(--ui-info-tint);
        padding: var(--space-compact) var(--space-md);
        border-radius: var(--radius-sm);
        border-left: 4px solid var(--ui-info-accent);

        .cascade-warning {
          margin: 0 0 var(--space-sm) 0;
          font-size: var(--type-small);
          font-weight: 500;
          color: var(--ui-info);
          display: flex;
          align-items: center;
          gap: var(--space-sm);

          .info-icon {
            font-size: var(--type-title);
            width: 18px;
            height: 18px;
            flex-shrink: 0;
          }
        }

        .cascade-versions {
          margin: 0;
          font-size: var(--type-small);
          color: var(--ui-info-strong);
        }

        .cascade-explanation {
          margin: var(--space-sm) 0 0 0;
          font-size: var(--type-caption);
          color: var(--ui-info-strong);
          line-height: 1.5;
          font-style: italic;
        }
      }

      .result-impact-info,
      .job-preservation-info {
        padding: var(--space-compact) var(--space-md);
        border-radius: var(--radius-sm);

        .info-heading {
          margin: 0 0 var(--space-sm) 0;
          font-size: var(--type-small);
          font-weight: 500;
          display: flex;
          align-items: center;
          gap: var(--space-sm);

          .info-icon {
            font-size: var(--type-title);
            width: 18px;
            height: 18px;
            flex-shrink: 0;
          }
        }

        .info-text {
          margin: 0;
          font-size: var(--type-small);
          line-height: 1.5;
        }

        .technical-fields {
          margin: var(--space-sm) 0 0 0;
          font-size: var(--type-caption);
          line-height: 1.5;
          color: var(--ui-muted);

          code {
            padding: var(--space-hairline) var(--space-xs);
            border-radius: var(--radius-xs);
            background-color: color-mix(in srgb, var(--ui-muted) 12%, transparent);
            font-family: monospace;
          }

          .field-group {
            display: inline-block;
            margin-right: var(--space-xs);
          }
        }
      }

      .result-impact-info {
        background-color: var(--ui-warning-bg);
        border-left: 4px solid var(--ui-warning-accent);
        color: var(--ui-brown);
      }

      .job-preservation-info {
        background-color: var(--ui-success-bg);
        border-left: 4px solid var(--ui-success-accent);
        color: var(--ui-success-strong);
      }

      .irreversible-warning {
        margin: 0;
        padding: var(--space-sm) var(--space-compact);
        background-color: var(--ui-error-tint);
        border-radius: var(--radius-sm);
        font-size: var(--type-caption);
        font-weight: 500;
        color: var(--ui-error-line);
        display: flex;
        align-items: flex-start;
        gap: var(--space-sm);

        .danger-icon {
          font-size: var(--type-title);
          width: 18px;
          height: 18px;
          flex-shrink: 0;
          margin-top: var(--space-2xs);
        }
      }
    }

    .confirmation-footer {
      flex-shrink: 0;
      padding: var(--space-compact) var(--space-lg) var(--space-md);
      display: flex;
      flex-direction: column;
      gap: var(--space-compact);
    }

    .scope-summary {
      padding: var(--space-sm) var(--space-compact);
      border: 2px solid var(--ui-warning-accent);
      border-radius: var(--radius-sm);
      background-color: var(--ui-warning-bg);
      color: var(--ui-brown);
      font-size: var(--type-small);
      line-height: 1.4;

      p {
        margin: var(--space-xs) 0 0;
      }

      .scope-filter-line {
        overflow-wrap: anywhere;
      }

      .filter-details-button {
        margin-top: var(--space-xs);
        max-width: 100%;
      }

      .confirmation-cascade {
        font-weight: 600;
      }
    }

    .dialog-actions {
      display: flex;
      flex-wrap: wrap;
      flex-shrink: 0;
      gap: var(--space-compact);
      justify-content: flex-end;

      button {
        display: flex;
        align-items: center;
        gap: var(--space-sm);
        min-width: 140px;

        mat-icon {
          font-size: var(--type-heading);
          width: 20px;
          height: 20px;
        }
      }

      .cancel-button {
        background-color: var(--ui-line);
        color: var(--ui-ink);

        &:hover {
          background-color: var(--ui-line-strong);
        }
      }

      .confirm-button {
        &:not(:disabled) {
          background-color: var(--ui-error-accent);
        }

        &:hover:not(:disabled) {
          background-color: var(--ui-error-line);
        }
      }
    }

    @media (max-width: 400px) {
      .dialog-header { padding: var(--space-md); gap: var(--space-sm); }
      .dialog-header .dialog-title { font-size: var(--type-title); }
      .dialog-content { padding: var(--space-md); }
      .confirmation-footer { padding: var(--space-sm) var(--space-md) var(--space-compact); gap: var(--space-sm); }
      .dialog-actions { gap: var(--space-sm); }
    }

    @media (max-height: 500px) {
      .reset-dialog-container { overflow-y: auto; }
      .dialog-content { overflow: visible; flex-shrink: 0; }
    }
  `]
})
export class ResetVersionDialogComponent {
  protected readonly preview = inject(ResetCodingPreviewState);
  private readonly dialog = inject(MatDialog);
  dialogRef = inject<MatDialogRef<ResetVersionDialogComponent, ResetVersionDialogResult>>(MatDialogRef);
  data = inject<ResetVersionDialogData>(MAT_DIALOG_DATA);

  protected versionLabel: string;
  protected cascadeVersions: string[] = [];
  protected resetVersions: string[] = [];
  protected confirmationImpactKey: string;
  protected cascadeImpactKey: string;
  resultImpactKey: string;
  protected readonly scope = signal<'global' | 'filtered'>('global');
  protected readonly unitInput = signal('');
  protected readonly pickedUnits = signal<string[]>([]);
  protected readonly variableInput = signal('');
  protected readonly unitFilters = computed(() => [...new Set([...this.pickedUnits(), ...this.parseFilters(this.unitInput())])]);
  protected readonly variableFilters = computed(() => this.parseFilters(this.variableInput()));
  protected readonly compactFilterSummary = computed(() => (
    [this.unitFilters(), this.variableFilters()].some(filters => filters.length > 3 || filters.join(', ').length > 40)
  ));

  protected readonly hasValidScope = computed(() => this.scope() === 'global' ||
    this.unitFilters().length > 0 || this.variableFilters().length > 0);

  protected readonly previewScope = computed<ResetCodingScope | null>(() => (this.hasValidScope() ? {
    version: this.data.version,
    unitFilters: this.scope() === 'filtered' ? this.unitFilters() : [],
    variableFilters: this.scope() === 'filtered' ? this.variableFilters() : []
  } : null));

  protected readonly canConfirm = computed(() => this.hasValidScope() && this.preview.canConfirm() &&
    this.preview.matches(this.data.workspaceId, this.previewScope()));

  constructor() {
    const data = this.data;

    this.versionLabel = data.versionLabel;
    this.cascadeVersions = data.cascadeVersions || [];
    this.resetVersions = [data.version, ...this.cascadeVersions];
    this.resultImpactKey = `coding-management.reset-dialog.result-impact.${data.version}`;
    this.confirmationImpactKey = `ui-text.reset-version-dialog.confirmation-impact.${data.version}`;
    this.cascadeImpactKey = `ui-text.reset-version-dialog.cascade-impact.${data.version}`;
    effect(() => this.preview.configure(data.workspaceId, this.previewScope()));
  }

  protected onCancel(): void {
    this.dialogRef.close();
  }

  protected showFilterDetails(): void {
    this.dialog.open(ResetFilterDetailsDialogComponent, {
      width: '650px',
      maxWidth: '95vw',
      data: { unitFilters: this.unitFilters(), variableFilters: this.variableFilters() }
    });
  }

  onConfirm(): void {
    if (!this.canConfirm()) return;
    this.dialogRef.close({
      unitFilters: this.scope() === 'filtered' ? this.unitFilters() : [],
      variableFilters: this.scope() === 'filtered' ? this.variableFilters() : []
    });
  }

  private parseFilters(value: string): string[] {
    return [...new Set(value.split(/[,;\r\n]+/).map(filter => filter.trim()).filter(Boolean))];
  }
}
