import { TranslateModule } from '@ngx-translate/core';
import { CommonModule } from '@angular/common';
import { Component, inject, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatExpansionModule } from '@angular/material/expansion';
import { MatTabsModule } from '@angular/material/tabs';
import { MatIconModule } from '@angular/material/icon';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import { JobDefinition } from '../../../coding/services/coding-job-backend.service';
import { CoderTraining } from '../../../coding/models/coder-training.model';
import { Coder } from '../../../coding/models/coder.model';
import { getJobDefinitionDisplayLabel } from '../../../coding/utils/job-definition-display.util';

export interface ExportSelectionDialogData {
  jobDefinitions: JobDefinition[];
  coderTrainings: CoderTraining[];
  coders: Coder[];
  selectedCombinedJobIds: string[];
}

export interface ExportSelectionDialogResult {
  selectedCombinedJobIds: string[];
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-export-selection-dialog',
  standalone: true,
  imports: [TranslateModule,
    CommonModule,
    FormsModule,
    MatDialogModule,
    MatButtonModule,
    MatCheckboxModule,
    MatExpansionModule,
    MatTabsModule,
    MatIconModule
  ],
  template: `
    <h2 mat-dialog-title>{{ 'ui-text.export-selection-dialog.title' | translate }}</h2>

    <mat-dialog-content class="dialog-content">
      <mat-tab-group>
        <mat-tab [label]="'process-overview.details.jobDefinitionCount' | translate">
          <div class="section">
            <div class="list">
              @for (def of data.jobDefinitions; track def.id) {
              <mat-expansion-panel class="definition-panel">
                <mat-expansion-panel-header>
                  <mat-panel-title>
                    <mat-checkbox
                      [checked]="isSelected(jobValue(def))"
                      (click)="$event.stopPropagation()"
                      (change)="toggle(jobValue(def))">
                      {{ getDefinitionLabel(def) }} {{ def.status ? '(' + def.status + ')' : '' }}
                    </mat-checkbox>
                    <span class="definition-summary">{{ getDefinitionSummary(def) }}</span>
                  </mat-panel-title>
                </mat-expansion-panel-header>

                <div class="details">
                  <div class="details-row">
                    <div class="details-title">{{ 'ws-admin.export-options.coders' | translate }}</div>
                    <div class="details-value">{{ getDefinitionCoders(def) || '-' }}</div>
                  </div>

                  <div class="details-row">
                    <div class="details-title">{{ 'coding.my-coding-jobs.job-variables' | translate }}</div>
                    <div class="details-value prewrap">{{ getDefinitionVariables(def) || '-' }}</div>
                  </div>

                  <div class="details-row">
                    <div class="details-title">{{ 'coding-management-manual.titles.variable-bundles' | translate }}</div>
                    <div class="details-value prewrap">{{ getDefinitionBundles(def) || '-' }}</div>
                  </div>
                </div>
              </mat-expansion-panel>
              }

              @if (!data.jobDefinitions.length) {
                <div class="empty">{{ 'ui-text.export-selection-dialog.no-definitions' | translate }}</div>
              }
            </div>
          </div>
        </mat-tab>

        <mat-tab [label]="'ui-text.export-selection-dialog.trainings' | translate">
          <div class="section">
            <div class="list">
              @for (training of data.coderTrainings; track training.id) {
              <div class="training-row">
                <mat-checkbox
                  [checked]="isSelected(trainingValue(training))"
                  (change)="toggle(trainingValue(training))">
                  {{ training.label || ('Training #' + training.id) }}
                </mat-checkbox>
              </div>
              }
              @if (!data.coderTrainings.length) {
                <div class="empty">{{ 'ui-text.export-selection-dialog.no-trainings' | translate }}</div>
              }
            </div>
          </div>
        </mat-tab>
      </mat-tab-group>
    </mat-dialog-content>

    <mat-dialog-actions align="end">
      <button mat-button (click)="clear()">{{ 'ui-text.export-selection-dialog.reset' | translate }}</button>
      <button mat-button (click)="cancel()">{{ 'cancel' | translate }}</button>
      <button mat-raised-button color="primary" (click)="apply()">
        {{ 'ui-text.export-selection-dialog.apply' | translate }}
      </button>
    </mat-dialog-actions>
  `,
  styles: [`
    .dialog-content {
      width: min(1100px, 92vw);
      max-width: 100%;
      max-height: 70vh;
      overflow: auto;
    }

    .section {
      padding: var(--space-compact) var(--space-xs);
    }

    .list {
      display: flex;
      flex-direction: column;
      gap: var(--space-sm);
    }

    .definition-panel {
      border: 1px solid var(--ws-line);
    }

    mat-expansion-panel-header {
      height: auto;
      min-height: 48px;
      padding: var(--space-sm) var(--ws-inset);
    }

    mat-panel-title {
      display: grid;
      gap: var(--space-xs);
      min-width: 0;
      margin-inline-end: var(--space-sm);
    }

    .definition-summary {
      padding-inline-start: var(--space-2xl);
      font-size: var(--type-label);
      color: var(--ws-muted);
    }

    .details {
      display: flex;
      flex-direction: column;
      gap: var(--space-sm-plus);
      padding: var(--space-sm) 0;
    }

    .details-row {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 160px), 1fr));
      gap: var(--space-compact);
      align-items: start;
    }

    .details-title {
      font-weight: 600;
      color: var(--ui-muted);
    }

    .details-value {
      color: var(--ui-muted);
    }

    .prewrap {
      white-space: pre-wrap;
      word-break: break-word;
      line-height: 1.35;
    }

    .training-row {
      padding: var(--space-xs-plus) 0;
    }

    .empty {
      padding: var(--space-compact) 0;
      color: var(--ui-muted);
    }
  `]
})
export class ExportSelectionDialogComponent {
  private readonly uiTranslate = injectUiTranslator();

  dialogRef = inject<MatDialogRef<ExportSelectionDialogComponent>>(MatDialogRef);
  protected data = inject<ExportSelectionDialogData>(MAT_DIALOG_DATA);

  private selected = new Set<string>();

  constructor() {
    for (const id of this.data.selectedCombinedJobIds ?? []) {
      this.selected.add(id);
    }
  }

  protected jobValue(def: JobDefinition): string {
    return `job_${def.id}`;
  }

  protected getDefinitionLabel(definition: JobDefinition): string {
    return getJobDefinitionDisplayLabel(definition);
  }

  protected trainingValue(training: CoderTraining): string {
    return `training_${training.id}`;
  }

  protected isSelected(value: string): boolean {
    return this.selected.has(value);
  }

  protected toggle(value: string): void {
    if (this.selected.has(value)) this.selected.delete(value);
    else this.selected.add(value);
  }

  protected clear(): void {
    this.selected.clear();
  }

  protected cancel(): void {
    this.dialogRef.close();
  }

  protected apply(): void {
    const result: ExportSelectionDialogResult = {
      selectedCombinedJobIds: Array.from(this.selected)
    };
    this.dialogRef.close(result);
  }

  protected getDefinitionSummary(def: JobDefinition): string {
    const varsCount = def.assignedVariables?.length ?? 0;
    const bundlesCount = def.assignedVariableBundles?.length ?? 0;
    const codersCount = def.assignedCoders?.length ?? 0;
    return this.uiTranslate('ui-text.export-selection-dialog.selection-summary', { varsCount: varsCount, bundlesCount: bundlesCount, codersCount: codersCount });
  }

  protected getDefinitionVariables(def: JobDefinition): string {
    const vars = def.assignedVariables ?? [];
    return vars.map(v => `${v.unitName}_${v.variableId}`).join(', ');
  }

  protected getDefinitionBundles(def: JobDefinition): string {
    const bundles = def.assignedVariableBundles ?? [];
    return bundles
      .map(b => {
        const count = b.variables?.length ?? 0;
        return `${b.name}${count ? ` (${count})` : ''}`;
      })
      .join(', ');
  }

  protected getDefinitionCoders(def: JobDefinition): string {
    const coderIds = def.assignedCoders ?? [];
    const codersById = new Map<number, Coder>();
    for (const coder of this.data.coders ?? []) {
      codersById.set(coder.id, coder);
    }

    return coderIds
      .map(id => {
        const coder = codersById.get(id);
        return coder?.displayName || coder?.name || `${id}`;
      })
      .join(', ');
  }
}
