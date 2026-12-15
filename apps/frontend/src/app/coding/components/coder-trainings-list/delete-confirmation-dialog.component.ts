import { Component, ChangeDetectionStrategy, inject } from '@angular/core';

import { MatButtonModule } from '@angular/material/button';
import {
  MatDialogActions, MatDialogContent, MatDialogTitle, MatDialogRef, MAT_DIALOG_DATA
} from '@angular/material/dialog';
import { TranslateModule } from '@ngx-translate/core';
import { CoderTraining } from '../../models/coder-training.model';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-delete-confirmation-dialog',
  standalone: true,
  imports: [MatButtonModule, MatDialogTitle, MatDialogContent, MatDialogActions, TranslateModule],
  template: `
    <h2 mat-dialog-title>{{ 'coding.trainings.delete.confirm.title' | translate }}</h2>
    <mat-dialog-content>
      <p>{{ 'coding.trainings.delete.confirm.message' | translate : { label: data.training.label, count: data.training.jobsCount, jobText: data.training.jobsCount === 1 ? 'Job' : 'Jobs' } }}</p>
      <p class="warning-text">{{ 'coding.trainings.delete.confirm.warning' | translate }}</p>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button (click)="onCancel()">{{ 'common.cancel' | translate }}</button>
      <button mat-raised-button color="warn" (click)="onConfirm()">{{ 'common.delete' | translate }}</button>
    </mat-dialog-actions>
  `,
  styles: [`
    .warning-text {
      color: var(--ui-error);
      font-weight: 500;
      margin-top: var(--space-md) !important;
    }
  `]
})
export class DeleteConfirmationDialog {
  dialogRef = inject<MatDialogRef<DeleteConfirmationDialog>>(MatDialogRef);
  protected data = inject<{
    training: CoderTraining;
  }>(MAT_DIALOG_DATA);

  protected onCancel(): void {
    this.dialogRef.close(false);
  }

  protected onConfirm(): void {
    this.dialogRef.close(true);
  }
}
