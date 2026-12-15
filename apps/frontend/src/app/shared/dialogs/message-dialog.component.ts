import {
  MAT_DIALOG_DATA, MatDialogClose
} from '@angular/material/dialog';
import {
  Component, OnInit, inject, ChangeDetectionStrategy
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { DialogComponent } from '../components/dialog/dialog.component';
import { injectUiTranslator } from '../utils/ui-translator';

export enum MessageType {
  error,
  warning,
  info
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <coding-box-dialog [titleText]="messageData.title"
      [variant]="messageData.type === 0 ? 'error' : messageData.type === 1 ? 'warning' : 'info'">
      {{ messageData.content }}
      <button dialogAction mat-raised-button color="primary" [mat-dialog-close]="false">
        {{ messageData.closeButtonLabel }}
      </button>
    </coding-box-dialog>
  `,
  imports: [DialogComponent, MatButton, MatDialogClose]
})
export class MessageDialogComponent implements OnInit {
  private readonly uiTranslate = injectUiTranslator();

  protected messageData = inject<MessageDialogData>(MAT_DIALOG_DATA);
  ngOnInit(): void {
    if ((typeof this.messageData.title === 'undefined') || (this.messageData.title.length === 0)) {
      switch (this.messageData.type) {
        case MessageType.error: {
          this.messageData.title = this.uiTranslate('ui-text.message-dialog.error-title');
          break;
        }
        case MessageType.warning: {
          this.messageData.title = this.uiTranslate('ui-text.message-dialog.warning-title');
          break;
        }
        default: {
          this.messageData.title = 'Hinweis';
          break;
        }
      }
    }
    if ((typeof this.messageData.closeButtonLabel === 'undefined') ||
      (this.messageData.closeButtonLabel.length === 0)) {
      this.messageData.closeButtonLabel = this.uiTranslate('deferred-view.close');
    }
  }
}

export interface MessageDialogData {
  type: MessageType;
  title: string;
  content: string;
  closeButtonLabel: string;
}
