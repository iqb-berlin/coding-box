import { TranslateModule } from '@ngx-translate/core';
import { Component, inject, ChangeDetectionStrategy } from '@angular/core';
import { MatDialogRef } from '@angular/material/dialog';

import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { CodingJobDefinitionsComponent } from '../coding-job-definitions/coding-job-definitions.component';
import { JobDefinition } from '../../services/coding-job-backend.service';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-job-definition-selection-dialog',
  standalone: true,
  imports: [TranslateModule,
    MatButtonModule,
    MatIconModule,
    MatFormFieldModule,
    MatInputModule,
    ReactiveFormsModule,
    CodingJobDefinitionsComponent
  ],
  template: `
    <div class="dialog-header">
      <h2>{{ 'coding.job-definition-picker-title' | translate }}</h2>
      <button mat-icon-button (click)="close()" [attr.aria-label]="'deferred-view.close' | translate">
        <mat-icon>close</mat-icon>
      </button>
    </div>
    <div class="dialog-config">
      <mat-form-field subscriptSizing="dynamic" appearance="outline" class="sample-count-field">
        <mat-label>{{ 'ui-text.job-definition-selection-dialog.default-sample-count' | translate }}</mat-label>
        <input matInput type="number" [formControl]="defaultSampleCountControl" min="1" max="1000">
        <mat-hint>{{ 'ui-text.job-definition-selection-dialog.sample-count-hint' | translate }}</mat-hint>
      </mat-form-field>
    </div>
    <div class="dialog-content">
      <coding-box-coding-job-definitions
        [selectionMode]="true"
        (definitionSelected)="onSelect($event)">
      </coding-box-coding-job-definitions>
    </div>
  `,
  styles: [`
    .dialog-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: var(--space-md) var(--space-lg);
      border-bottom: 1px solid var(--color-border-light, var(--ui-line));
    }
    .dialog-header h2 {
      margin: 0;
      font-size: var(--type-heading);
    }
    .dialog-config {
      padding: var(--space-md) var(--space-lg);
      background-color: var(--ui-canvas);
      border-bottom: 1px solid var(--color-border-light, var(--ui-line));
    }
    .sample-count-field {
      width: 100%;
      max-width: 300px;
    }
    .dialog-content {
      padding: var(--space-lg);
      height: 60vh;
      overflow-y: auto;
    }
  `]
})
export class JobDefinitionSelectionDialogComponent {
  private dialogRef = inject(MatDialogRef<JobDefinitionSelectionDialogComponent>);

  protected defaultSampleCountControl = new FormControl(10, [
    Validators.required,
    Validators.min(1),
    Validators.max(1000)
  ]);

  protected close(): void {
    this.dialogRef.close();
  }

  protected onSelect(definition: JobDefinition): void {
    if (this.defaultSampleCountControl.valid) {
      this.dialogRef.close({
        jobDefinition: definition,
        defaultSampleCount: this.defaultSampleCountControl.value
      });
    }
  }
}
