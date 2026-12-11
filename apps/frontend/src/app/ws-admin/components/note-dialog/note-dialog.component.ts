import { TranslateModule } from '@ngx-translate/core';
import {
  ChangeDetectorRef, Component, OnInit, inject, ChangeDetectionStrategy, DestroyRef
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle
} from '@angular/material/dialog';

import { MatButton, MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { FormsModule } from '@angular/forms';
import { MatTooltip } from '@angular/material/tooltip';
import { MatSnackBar } from '@angular/material/snack-bar';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import { UnitNoteDto } from '../../../../../../../api-dto/unit-notes/unit-note.dto';
import { UnitNoteService } from '../../../shared/services/unit/unit-note.service';
import { SessionRecoveryService } from '../../../core/services/session-recovery.service';
import { AppService } from '../../../core/services/app.service';
import { CreateUnitNoteDto } from '../../../../../../../api-dto/unit-notes/create-unit-note.dto';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-note-dialog',
  template: `
    <div class="dialog-header">
      <h1 mat-dialog-title>{{ data.title || 'Unit Notizen' }}</h1>
      <div class="header-info">
        <span class="note-count">{{ 'ui-text.note-dialog.count' | translate: { length: (notes.length) } }}</span>
      </div>
    </div>

    <div mat-dialog-content>
      <div class="notes-section">
        <div class="section-header">
          <h2>{{ 'coding.trainings.compare.notes' | translate }}</h2>
        </div>

        <div class="notes-container">
          <div class="notes-list">
            @for (note of notes; track note.id) {
              <div class="note-item">
                <div class="note-header">
                  <span class="note-date">{{ formatDate(note.updatedAt) }}</span>
                  <div class="note-actions">
                    <button mat-icon-button (click)="deleteNote(note.id)" class="note-action-button" [matTooltip]="'accessibility.actions.delete-note' | translate" [attr.aria-label]="'accessibility.actions.delete-note' | translate">
                      <mat-icon>delete</mat-icon>
                    </button>
                  </div>
                </div>
                <div class="note-content">
                  {{ note.note }}
                </div>
              </div>
            }
          </div>
          <div class="add-note-form">
            <mat-form-field appearance="outline" class="note-input">
              <mat-label>{{ 'ui-text.note-dialog.new-note' | translate }}</mat-label>
              <textarea matInput [(ngModel)]="newNoteText" [placeholder]="'ui-text.note-dialog.placeholder' | translate" rows="3"></textarea>
            </mat-form-field>
            <button mat-raised-button color="primary" (click)="addNote()" class="add-note-button">
              <mat-icon>add</mat-icon>
              {{ 'ui-text.note-dialog.add' | translate }}
            </button>
          </div>
        </div>
      </div>
    </div>

    <div mat-dialog-actions align="end">
      <button mat-stroked-button (click)="closeDialog()">{{ 'deferred-view.close' | translate }}</button>
    </div>
    `,
  styles: [`
    /* Dialog Header */
    .dialog-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 0 16px;
      margin-bottom: 8px;
    }

    h1 {
      margin: 0;
      font-size: 24px;
      color: #1976d2;
    }

    .header-info {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: 8px;
    }

    .note-count {
      background-color: #e3f2fd;
      color: #1976d2;
      padding: 4px 8px;
      border-radius: 16px;
      font-size: 14px;
      font-weight: 500;
    }

    /* Section Headers */
    .section-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 16px;
      border-bottom: 1px solid #e0e0e0;
      padding-bottom: 8px;
    }

    h2 {
      margin: 0;
      font-size: 18px;
      color: #333;
      font-weight: 500;
    }

    /* Notes Section */
    .notes-section {
      background-color: #f9f9f9;
      border-radius: 8px;
      padding: 16px;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
    }

    .notes-container {
      display: flex;
      flex-direction: column;
      gap: 16px;
    }

    .notes-list {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .note-item {
      background-color: white;
      border-radius: 8px;
      padding: 12px;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.1);
    }

    .note-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 8px;
      padding-bottom: 4px;
      border-bottom: 1px dashed #e0e0e0;
      min-height: 36px;
    }

    .note-date {
      font-size: 12px;
      color: #757575;
      font-style: italic;
    }

    .note-actions {
      display: flex;
      align-items: center;
    }

    .note-action-button {
      width: 36px;
      height: 36px;
      background-color: rgba(244, 67, 54, 0.1);
      margin-right: 4px;
      transition: all 0.2s ease;
      display: flex;
      justify-content: center;
      align-items: center;
      border-radius: 50%;
      padding: 0;
      overflow: visible;
    }

    .note-action-button:hover {
      background-color: rgba(244, 67, 54, 0.2);
      transform: scale(1.05);
    }

    .note-action-button mat-icon {
      font-size: 20px;
      width: 20px;
      height: 20px;
      color: #f44336;
      margin: 0;
    }

    .note-content {
      font-size: 14px;
      color: #333;
      white-space: pre-wrap;
      word-break: break-word;
    }

    .add-note-form {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin-top: 16px;
    }

    .note-input {
      width: 100%;
    }

    .add-note-button {
      align-self: flex-end;
    }

    /* Dialog Content and Actions */
    mat-dialog-content {
      max-height: 500px;
      overflow-y: auto;
      padding: 0 16px;
    }

    mat-dialog-actions {
      margin-top: 16px;
      padding: 8px 16px;
      border-top: 1px solid #eee;
    }

    button[mat-stroked-button] {
      min-width: 100px;
    }
  `],
  imports: [TranslateModule,
    MatDialogContent,
    MatDialogTitle,
    MatDialogActions,
    MatButton,
    MatIconButton,
    MatIcon,
    MatFormField,
    MatLabel,
    MatInput,
    FormsModule,
    MatTooltip
  ],
  standalone: true
})
export class NoteDialogComponent implements OnInit {
  private readonly uiTranslate = injectUiTranslator();

  private readonly destroyRef = inject(DestroyRef);

  dialogRef = inject<MatDialogRef<NoteDialogComponent>>(MatDialogRef);
  protected data = inject<{
    unitId: number;
    notes: UnitNoteDto[];
    title?: string;
  }>(MAT_DIALOG_DATA);

  private unitNoteService = inject(UnitNoteService);
  private appService = inject(AppService);
  private readonly recovery = inject(SessionRecoveryService);
  private readonly draftKey = `unit-note:${this.appService.selectedWorkspaceId}:${this.data.unitId}`;
  private snackBar = inject(MatSnackBar);
  private cdr = inject(ChangeDetectorRef);

  notes: UnitNoteDto[] = [];
  protected newNoteText: string = '';

  ngOnInit(): void {
    this.notes = [...this.data.notes];
    const owner = this.appService.loggedUser?.sub;
    if (!owner) return;
    this.newNoteText = this.recovery.consumeDraft<string>(this.draftKey) ?? '';
    this.destroyRef.onDestroy(this.recovery.registerProvider({
      key: this.draftKey,
      capture: () => (this.appService.loggedUser?.sub === owner ? this.newNoteText : null)
    }));
    this.dialogRef.beforeClosed().pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      if (!this.appService.needsReAuthentication) this.recovery.clearDraft(this.draftKey);
    });
  }

  /**
   * Format a date to a readable string
   * @param date The date to format
   * @returns A formatted date string
   */
  protected formatDate(date: Date): string {
    return new Date(date).toLocaleString('de-DE', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  /**
   * Add a new note to the unit
   */
  protected addNote(): void {
    if (!this.newNoteText.trim()) {
      this.snackBar.open(
        this.uiTranslate('ui-text.note-dialog.text-required'),
        this.uiTranslate('ws-admin.export-options.item-dataset-diagnostics-severity-error'),
        { duration: 3000 }
      );
      return;
    }

    const createNoteDto: CreateUnitNoteDto = {
      unitId: this.data.unitId,
      note: this.newNoteText.trim()
    };

    this.unitNoteService.createUnitNote(
      this.appService.selectedWorkspaceId,
      createNoteDto
    ).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: note => {
        this.notes.unshift(note); // Add to the beginning of the array
        this.newNoteText = '';
        this.recovery.clearDraft(this.draftKey);
        this.cdr.markForCheck();

        this.snackBar.open(
          this.uiTranslate('ui-text.note-dialog.add-success'),
          'Erfolg',
          { duration: 3000 }
        );
      },
      error: () => {
        this.snackBar.open(
          this.uiTranslate('ui-text.note-dialog.add-failed'),
          this.uiTranslate('ws-admin.export-options.item-dataset-diagnostics-severity-error'),
          { duration: 3000 }
        );
      }
    });
  }

  /**
   * Delete a note from the unit
   * @param noteId The ID of the note to delete
   */
  protected deleteNote(noteId: number): void {
    this.unitNoteService.deleteUnitNote(
      this.appService.selectedWorkspaceId,
      noteId
    ).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: success => {
        if (success) {
          this.notes = this.notes.filter(note => note.id !== noteId);
          this.cdr.markForCheck();

          this.snackBar.open(
            this.uiTranslate('ui-text.note-dialog.delete-success'),
            'Erfolg',
            { duration: 3000 }
          );
        } else {
          this.snackBar.open(
            this.uiTranslate('ui-text.note-dialog.delete-failed'),
            this.uiTranslate('ws-admin.export-options.item-dataset-diagnostics-severity-error'),
            { duration: 3000 }
          );
        }
      },
      error: () => {
        this.snackBar.open(
          this.uiTranslate('ui-text.note-dialog.delete-failed'),
          this.uiTranslate('ws-admin.export-options.item-dataset-diagnostics-severity-error'),
          { duration: 3000 }
        );
      }
    });
  }

  /**
   * Closes the dialog and returns the updated notes
   */
  protected closeDialog(): void {
    this.dialogRef.close(this.notes);
  }
}
