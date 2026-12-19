import {
  Component, OnInit, inject, ChangeDetectionStrategy
} from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogClose } from '@angular/material/dialog';
import { TranslateService, TranslateModule } from '@ngx-translate/core';

import { MatButton } from '@angular/material/button';
import { DialogComponent } from '../components/dialog/dialog.component';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-confirm-dialog',
  standalone: true,
  template: `
    <coding-box-dialog [titleText]="confirmData.title">
      <p>{{ confirmData.content }}</p>
      <button dialogAction mat-raised-button color="primary" [mat-dialog-close]="true">
        {{ confirmData.confirmButtonLabel }}
      </button>
      @if (confirmData.alternativeButtonLabel) {
      <button dialogAction
        mat-raised-button
        [mat-dialog-close]="confirmData.alternativeButtonValue ?? 'alternative'"
      >
        {{ confirmData.alternativeButtonLabel }}
      </button>
      }
      @if (showCancel) {
      <button dialogAction mat-raised-button [mat-dialog-close]="false">
        {{ confirmData.cancelButtonLabel || ('workspace.cancel' | translate) }}
      </button>
      }
    </coding-box-dialog>
  `,
  imports: [
    DialogComponent,
    MatButton,
    MatDialogClose,
    TranslateModule
  ]
})
export class ConfirmDialogComponent implements OnInit {
  protected confirmData = inject<ConfirmDialogData>(MAT_DIALOG_DATA);
  private translateService = inject(TranslateService);

  protected showCancel = true;
  ngOnInit(): void {
    if (
      typeof this.confirmData.title === 'undefined' ||
      this.confirmData.title.length === 0
    ) {
      this.confirmData.title = this.translateService.instant(
        'workspace.please-confirm!'
      );
    }
    if (
      typeof this.confirmData.confirmButtonLabel === 'undefined' ||
      this.confirmData.confirmButtonLabel.length === 0
    ) {
      this.confirmData.confirmButtonLabel =
        this.translateService.instant('workspace.confirm!');
    }
    if (!this.confirmData.showCancel) {
      this.showCancel = false;
    }
  }
}

export interface ConfirmDialogData {
  title: string;
  content: string;
  confirmButtonLabel: string;
  showCancel: boolean;
  alternativeButtonLabel?: string;
  alternativeButtonValue?: unknown;
  cancelButtonLabel?: string;
}
