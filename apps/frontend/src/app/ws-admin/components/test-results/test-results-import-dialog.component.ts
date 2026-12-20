import { TranslateModule } from '@ngx-translate/core';
import { Component, ChangeDetectionStrategy, inject } from '@angular/core';

import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatDividerModule } from '@angular/material/divider';
import { MatListModule } from '@angular/material/list';

export type TestResultsImportDialogResult = {
  type: 'testcenter' | 'responses' | 'logs';
};

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-test-results-import-dialog',
  standalone: true,
  imports: [TranslateModule,
    MatDialogModule,
    MatButtonModule,
    MatIconModule,
    MatDividerModule,
    MatListModule
  ],
  template: `
    <h2 mat-dialog-title>{{ 'ui-text.test-results-import-dialog.title' | translate }}</h2>
    <mat-dialog-content>
      <mat-action-list>
        <button type="button" mat-list-item (click)="selectImportType('testcenter')">
          <mat-icon matListItemIcon>cloud_download</mat-icon>
          <span matListItemTitle>{{ 'ui-text.test-results-import-dialog.test-center' | translate }}</span>
          <span matListItemLine>{{ 'ui-text.test-results-import-dialog.test-center-hint' | translate }}</span>
        </button>
        <mat-divider></mat-divider>
        <button type="button" mat-list-item (click)="selectImportType('responses')">
          <mat-icon matListItemIcon>upload</mat-icon>
          <span matListItemTitle>{{ 'ui-text.test-results-import-dialog.upload-responses' | translate }}</span>
          <span matListItemLine>{{ 'ui-text.test-results-import-dialog.responses-hint' | translate }}</span>
        </button>
        <mat-divider></mat-divider>
        <button type="button" mat-list-item (click)="selectImportType('logs')">
          <mat-icon matListItemIcon>upload</mat-icon>
          <span matListItemTitle>{{ 'ui-text.test-results-import-dialog.upload-logs' | translate }}</span>
          <span matListItemLine>{{ 'ui-text.test-results-import-dialog.logs-hint' | translate }}</span>
        </button>
      </mat-action-list>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button (click)="cancel()">{{ 'cancel' | translate }}</button>
    </mat-dialog-actions>
  `,
  styleUrl: './test-results-transfer-options.scss'
})
export class TestResultsImportDialogComponent {
  private dialogRef = inject<MatDialogRef<TestResultsImportDialogComponent>>(MatDialogRef);

  protected selectImportType(type: 'testcenter' | 'responses' | 'logs'): void {
    this.dialogRef.close({ type });
  }

  protected cancel(): void {
    this.dialogRef.close(undefined);
  }
}
