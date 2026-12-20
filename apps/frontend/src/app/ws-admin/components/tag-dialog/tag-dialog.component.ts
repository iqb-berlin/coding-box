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
import { UnitTagDto } from '../../../../../../../api-dto/unit-tags/unit-tag.dto';
import { UnitTagService } from '../../../shared/services/unit/unit-tag.service';
import { AppService } from '../../../core/services/app.service';
import { CreateUnitTagDto } from '../../../../../../../api-dto/unit-tags/create-unit-tag.dto';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-tag-dialog',
  template: `
    <div class="dialog-header">
      <h1 mat-dialog-title>{{ data.title || 'Unit Tags' }}</h1>
      <div class="header-info">
        <span class="tag-count">{{ 'ui-text.tag-dialog.count' | translate: { length: (tags.length) } }}</span>
      </div>
    </div>

    <div mat-dialog-content>
      <div class="tags-section">
        <div class="section-header">
          <h2>{{ 'test-results-search.table-headers.tags' | translate }}</h2>
        </div>

        <div class="tags-container">
          <div class="tags-list">
            @for (tag of tags; track tag) {
              <div class="tag-item" [style.background-color]="tag.color || 'var(--ui-info-tint)'">
                <span class="tag-text" [style.color]="getContrastColor(tag.color)">{{ tag.tag }}</span>
                <div class="tag-actions">
                  <button mat-icon-button (click)="deleteTag(tag.id)" class="tag-action-button" [matTooltip]="'accessibility.actions.delete-tag' | translate" [attr.aria-label]="'accessibility.actions.delete-tag' | translate">
                    <mat-icon [style.color]="getContrastColor(tag.color)">close</mat-icon>
                  </button>
                </div>
              </div>
            }
          </div>
          <div class="add-tag-form">
            <mat-form-field appearance="outline" class="tag-input">
              <mat-label>{{ 'ui-text.tag-dialog.new-tag' | translate }}</mat-label>
              <input matInput [(ngModel)]="newTagText" [placeholder]="'ui-text.tag-dialog.placeholder' | translate">
            </mat-form-field>
            <button mat-raised-button color="primary" (click)="addTag()" class="add-tag-button">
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
      padding: 0 var(--space-md);
      margin-bottom: var(--space-sm);
    }

    h1 {
      margin: 0;
      font-size: var(--type-display);
      color: var(--primary);
    }

    .header-info {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: var(--space-sm);
    }

    .tag-count {
      background-color: var(--ws-canvas);
      color: var(--primary);
      padding: var(--space-xs) var(--space-sm);
      border-radius: var(--radius-xl);
      font-size: var(--type-label);
      font-weight: 500;
    }

    /* Section Headers */
    .section-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: var(--space-md);
      border-bottom: 1px solid var(--ui-line);
      padding-bottom: var(--space-sm);
    }

    h2 {
      margin: 0;
      font-size: var(--type-title);
      color: var(--ui-ink);
      font-weight: 500;
    }

    /* Tags Section */
    .tags-section {
      background-color: var(--ui-canvas);
      border-radius: var(--radius-md);
      padding: var(--space-md);
      box-shadow: 0 1px 3px color-mix(in srgb, var(--ui-shadow) 8%, transparent);
    }

    .tags-container {
      display: flex;
      flex-direction: column;
      gap: var(--space-md);
    }

    .tags-list {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-sm);
    }

    .tag-item {
      display: flex;
      align-items: center;
      padding: var(--space-xs) var(--space-sm);
      border-radius: var(--radius-xl);
      font-size: var(--type-label);
      font-weight: 500;
      box-shadow: 0 1px 2px color-mix(in srgb, var(--ui-shadow) 10%, transparent);
    }

    .tag-text {
      margin-right: var(--space-xs);
    }

    .tag-actions {
      display: flex;
      align-items: center;
    }

    .tag-action-button {
      width: 45px;
      height: 30px;
      display: flex;
      justify-content: center;
      align-items: center;
      background-color: color-mix(in srgb, var(--ui-error-accent) 10%, transparent);
      border-radius: var(--radius-xl);
      transition: all 0.2s ease;
    }

    .tag-action-button:hover {
      background-color: color-mix(in srgb, var(--ui-error-accent) 20%, transparent);
      transform: scale(1.05);
    }

    .tag-action-button mat-icon {
      font-size: var(--type-title);
      width: 18px;
      height: 18px;
      margin: 0;
      color: var(--ui-error);
    }

    .add-tag-form {
      display: flex;
      align-items: center;
      gap: var(--space-sm);
      margin-top: var(--space-sm);
    }

    .tag-input {
      flex: 1;
    }

    /* Dialog Content and Actions */
    mat-dialog-content {
      max-height: 400px;
      overflow-y: auto;
      padding: 0 var(--space-md);
    }

    mat-dialog-actions {
      margin-top: var(--space-md);
      padding: var(--space-sm) var(--space-md);
      border-top: 1px solid var(--ui-surface-muted);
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
export class TagDialogComponent implements OnInit {
  private readonly uiTranslate = injectUiTranslator();

  private readonly destroyRef = inject(DestroyRef);

  dialogRef = inject<MatDialogRef<TagDialogComponent>>(MatDialogRef);
  protected data = inject<{
    unitId: number;
    tags: UnitTagDto[];
    title?: string;
  }>(MAT_DIALOG_DATA);

  private unitTagService = inject(UnitTagService);
  private appService = inject(AppService);
  private snackBar = inject(MatSnackBar);
  private cdr = inject(ChangeDetectorRef);

  tags: UnitTagDto[] = [];
  protected newTagText: string = '';

  ngOnInit(): void {
    this.tags = [...this.data.tags];
  }

  /**
   * Add a new tag to the unit
   */
  protected addTag(): void {
    if (!this.newTagText.trim()) {
      this.snackBar.open(
        this.uiTranslate('ui-text.tag-dialog.text-required'),
        this.uiTranslate('ws-admin.export-options.item-dataset-diagnostics-severity-error'),
        { duration: 3000 }
      );
      return;
    }

    const createTagDto: CreateUnitTagDto = {
      unitId: this.data.unitId,
      tag: this.newTagText.trim()
    };

    this.unitTagService.createUnitTag(
      this.appService.selectedWorkspaceId,
      createTagDto
    ).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: tag => {
        this.tags.push(tag);
        this.newTagText = ''; // Clear the input field
        this.cdr.markForCheck();

        this.snackBar.open(
          this.uiTranslate('ui-text.tag-dialog.add-success'),
          'Erfolg',
          { duration: 3000 }
        );
      },
      error: () => {
        this.snackBar.open(
          this.uiTranslate('ui-text.tag-dialog.add-failed'),
          this.uiTranslate('ws-admin.export-options.item-dataset-diagnostics-severity-error'),
          { duration: 3000 }
        );
      }
    });
  }

  /**
   * Delete a tag from the unit
   * @param tagId The ID of the tag to delete
   */
  protected deleteTag(tagId: number): void {
    this.unitTagService.deleteUnitTag(
      this.appService.selectedWorkspaceId,
      tagId
    ).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: success => {
        if (success) {
          this.tags = this.tags.filter(tag => tag.id !== tagId);
          this.cdr.markForCheck();

          this.snackBar.open(
            this.uiTranslate('ui-text.tag-dialog.delete-success'),
            'Erfolg',
            { duration: 3000 }
          );
        } else {
          this.snackBar.open(
            this.uiTranslate('ui-text.tag-dialog.delete-failed'),
            this.uiTranslate('ws-admin.export-options.item-dataset-diagnostics-severity-error'),
            { duration: 3000 }
          );
        }
      },
      error: () => {
        this.snackBar.open(
          this.uiTranslate('ui-text.tag-dialog.delete-failed'),
          this.uiTranslate('ws-admin.export-options.item-dataset-diagnostics-severity-error'),
          { duration: 3000 }
        );
      }
    });
  }

  /**
   * Determines the appropriate text color (black or white) based on the background color
   * @param backgroundColor The background color in any valid CSS format (hex, rgb, etc.)
   * @returns Either 'black' or 'white' depending on the background brightness
   */
  protected getContrastColor(backgroundColor?: string): string {
    // If no color is provided, return black (for default light backgrounds)
    if (!backgroundColor) {
      return '#000000';
    }

    // Convert the color to RGB
    let r: number;
    let g: number;
    let b: number;

    // Handle hex colors
    if (backgroundColor.startsWith('#')) {
      const hex = backgroundColor.slice(1);

      // Handle shorthand hex (#RGB)
      if (hex.length === 3) {
        r = parseInt(hex[0] + hex[0], 16);
        g = parseInt(hex[1] + hex[1], 16);
        b = parseInt(hex[2] + hex[2], 16);
      } else if (hex.length === 6) {
        // Handle full hex (#RRGGBB)
        r = parseInt(hex.slice(0, 2), 16);
        g = parseInt(hex.slice(2, 4), 16);
        b = parseInt(hex.slice(4, 6), 16);
      } else {
        // Invalid hex, return black
        return '#000000';
      }
    } else if (backgroundColor.startsWith('rgb')) {
      // Handle rgb/rgba colors
      const rgbMatch = backgroundColor.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*[\d.]+)?\)/);
      if (rgbMatch) {
        r = parseInt(rgbMatch[1], 10);
        g = parseInt(rgbMatch[2], 10);
        b = parseInt(rgbMatch[3], 10);
      } else {
        // Invalid rgb format, return black
        return '#000000';
      }
    } else {
      // Unsupported color format, return black
      return '#000000';
    }

    // Calculate brightness using the YIQ formula
    // This formula gives more weight to colors that the human eye is more sensitive to
    const brightness = (r * 299 + g * 587 + b * 114) / 1000;

    // Return white for dark backgrounds, black for light backgrounds
    return brightness >= 128 ? '#000000' : '#ffffff';
  }

  /**
   * Closes the dialog and returns the updated tags
   */
  protected closeDialog(): void {
    this.dialogRef.close(this.tags);
  }
}
