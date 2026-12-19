import { CommonModule } from '@angular/common';
import { Component, ChangeDetectionStrategy, inject } from '@angular/core';
import { MatDialogModule, MAT_DIALOG_DATA } from '@angular/material/dialog';
import type { MatDialogRef } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { BehaviorSubject, Observable } from 'rxjs';
import { ProgressComponent } from '../../../shared/components/progress/progress.component';

export type TestResultsImportProgressPhase =
  | 'uploading'
  | 'preparingUpload'
  | 'readingFile'
  | 'processing'
  | 'refreshingOverview'
  | 'preparingResult'
  | 'completed'
  | 'failed';

export interface TestResultsImportProgressState {
  title: string;
  icon: string;
  phase: TestResultsImportProgressPhase;
  phaseLabel: string;
  message: string;
  percent?: number;
  completed?: number;
  total?: number;
  currentItem?: string;
  mode?: 'determinate' | 'indeterminate';
}

export interface TestResultsImportProgressDialogData {
  state$: Observable<TestResultsImportProgressState>;
}

export interface TestResultsImportProgressHandle {
  dialogRef: MatDialogRef<TestResultsImportProgressDialogComponent>;
  state$: BehaviorSubject<TestResultsImportProgressState>;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-test-results-import-progress-dialog',
  standalone: true,
  imports: [
    CommonModule,
    MatDialogModule,
    MatIconModule,
    ProgressComponent,
    MatProgressSpinner
  ],
  templateUrl: './test-results-import-progress-dialog.component.html',
  styleUrls: ['./test-results-import-progress-dialog.component.scss']
})
export class TestResultsImportProgressDialogComponent {
  protected data = inject<TestResultsImportProgressDialogData>(MAT_DIALOG_DATA);
}
