import {
  Component, inject, ChangeDetectionStrategy, signal
} from '@angular/core';
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle
} from '@angular/material/dialog';

import { MatButton } from '@angular/material/button';
import { MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { FormsModule } from '@angular/forms';
import { TranslateModule } from '@ngx-translate/core';
import { wasReportedAsBackendOutage } from '../../../core/services/backend-outage.service';

export interface CodingJobCommentDialogData {
  comment: string;
  save: (comment: string) => Promise<void>;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-coding-job-comment-dialog',
  template: `
    <h1 mat-dialog-title>{{ 'coding.comment-dialog.title' | translate }}</h1>

    <div mat-dialog-content>
      <mat-form-field appearance="outline" class="comment-input">
        <mat-label>{{ 'coding.comment-dialog.label' | translate }}</mat-label>
        <textarea matInput [(ngModel)]="commentText" [readonly]="saving()" [placeholder]="'coding.comment-dialog.placeholder' | translate" rows="5"></textarea>
      </mat-form-field>
      @if (saveFailed()) {
        <p role="alert">{{ 'coding.comment-dialog.save-failed' | translate }}</p>
      }
    </div>

    <div mat-dialog-actions align="end">
      <button mat-stroked-button [disabled]="saving()" (click)="closeDialog()">{{ 'coding.comment-dialog.cancel' | translate }}</button>
      <button mat-raised-button color="primary" [disabled]="saving()" (click)="saveComment()">{{ 'coding.comment-dialog.save' | translate }}</button>
    </div>
  `,
  styles: [`
    .comment-input {
      width: 100%;
      margin-top: var(--space-md);
    }

    mat-dialog-content {
      min-width: 400px;
    }

    mat-dialog-actions {
      margin-top: var(--space-md);
      padding: var(--space-sm) var(--space-md);
    }
  `],
  imports: [
    MatDialogContent,
    MatDialogTitle,
    MatDialogActions,
    MatButton,
    MatFormField,
    MatLabel,
    MatInput,
    FormsModule,
    TranslateModule
  ],
  standalone: true
})
export class CodingJobCommentDialogComponent {
  private readonly dialogRef = inject<MatDialogRef<CodingJobCommentDialogComponent>>(MatDialogRef);
  private readonly data = inject<CodingJobCommentDialogData>(MAT_DIALOG_DATA);
  protected commentText = this.data.comment;
  protected readonly saving = signal(false);
  protected readonly saveFailed = signal(false);

  protected async saveComment(): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);
    this.saveFailed.set(false);
    this.dialogRef.disableClose = true;
    try {
      await this.data.save(this.commentText);
    } catch (error) {
      this.saveFailed.set(!wasReportedAsBackendOutage(error));
      this.saving.set(false);
      this.dialogRef.disableClose = false;
      return;
    }
    this.dialogRef.close();
  }

  protected closeDialog(): void {
    this.dialogRef.close();
  }
}
