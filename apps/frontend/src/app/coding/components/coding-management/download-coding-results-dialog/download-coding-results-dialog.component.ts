import {
  ChangeDetectorRef, Component, OnInit, ChangeDetectionStrategy, DestroyRef, inject
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

import { MatDialogModule, MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatDividerModule } from '@angular/material/divider';
import { MatRadioModule } from '@angular/material/radio';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { MatCardModule } from '@angular/material/card';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { TranslateModule } from '@ngx-translate/core';
import { MissingsProfileService } from '../../../services/missings-profile.service';

export type CodingResultsExportFormat = 'csv' | 'excel';

export interface DownloadCodingResultsDialogData {
  workspaceId: number;
  currentVersion: 'v1' | 'v2' | 'v3';
  hasGeoGebraResponses?: boolean;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-download-coding-results-dialog',
  standalone: true,
  imports: [
    MatDialogModule,
    MatButtonModule,
    MatIconModule,
    MatDividerModule,
    MatRadioModule,
    MatFormFieldModule,
    MatSelectModule,
    MatCardModule,
    FormsModule,
    ReactiveFormsModule,
    MatCheckboxModule,
    TranslateModule
  ],
  template: `
    <h2 mat-dialog-title class="dialog-title">
      <mat-icon class="title-icon">download</mat-icon>
      {{ 'coding-management.download-dialog.title' | translate }}
    </h2>

    <mat-dialog-content class="dialog-content">
      <p class="info-text">
        {{ 'coding-management.download-dialog.info-message' | translate }}
      </p>

      <mat-card class="section-card version-card">
        <mat-card-header>
          <mat-card-title>{{ 'coding-management.download-dialog.select-version' | translate }}</mat-card-title>
        </mat-card-header>
        <mat-card-content>
          <mat-radio-group [(ngModel)]="selectedVersion" (ngModelChange)="onVersionChange()" class="radio-group">
            <mat-radio-button value="v1" class="radio-option">
              <div class="radio-content">
                <span class="option-title">{{ 'coding-management.statistics.first-autocode-run' | translate }}</span>
                <span class="option-description">{{ 'coding-management.download-dialog.v1-description' | translate }}</span>
              </div>
            </mat-radio-button>

            <mat-radio-button value="v2" class="radio-option">
              <div class="radio-content">
                <span class="option-title">{{ 'coding-management.statistics.manual-coding-run' | translate }}</span>
                <span class="option-description">{{ 'coding-management.download-dialog.v2-description' | translate }}</span>
              </div>
            </mat-radio-button>

            <mat-radio-button value="v3" class="radio-option">
              <div class="radio-content">
                <span class="option-title">{{ 'coding-management.statistics.second-autocode-run' | translate }}</span>
                <span class="option-description">{{ 'coding-management.download-dialog.v3-description' | translate }}</span>
              </div>
            </mat-radio-button>
          </mat-radio-group>
        </mat-card-content>
      </mat-card>

      <mat-card class="section-card">
          <mat-card-header>
            <mat-card-title>{{ 'coding-management.download-dialog.select-missings-profile' | translate }}</mat-card-title>
          </mat-card-header>
          <mat-card-content>
            <mat-form-field appearance="outline" class="profile-select">
              <mat-label>{{ 'coding-management.download-dialog.missings-profile' | translate }}</mat-label>
              <mat-select [(ngModel)]="selectedMissingsProfileId" [disabled]="isLoadingMissingsProfiles">
                @for (profile of missingsProfiles; track profile.id) {
                  <mat-option [value]="profile.id">{{ profile.label }}</mat-option>
                }
              </mat-select>
            </mat-form-field>
            @if (isLoadingMissingsProfiles) {
              <p class="profile-hint">{{ 'coding-management.download-dialog.loading-missings-profiles' | translate }}</p>
            } @else if (missingsProfilesError) {
              <p class="profile-error">{{ 'coding-management.download-dialog.missings-profiles-error' | translate }}</p>
            } @else if (!missingsProfiles.length) {
              <p class="profile-error">{{ 'coding-management.download-dialog.no-missings-profiles' | translate }}</p>
            }
          </mat-card-content>
      </mat-card>

      <mat-card class="section-card format-card">
        <mat-card-header>
          <mat-card-title>{{ 'coding-management.download-dialog.select-format' | translate }}</mat-card-title>
        </mat-card-header>
        <mat-card-content>
          <mat-radio-group [(ngModel)]="selectedFormat" (ngModelChange)="onSelectedFormatChange()" class="radio-group format-group">
            <mat-radio-button value="csv" class="radio-option">
              <div class="radio-content">
                <mat-icon>table_chart</mat-icon>
                <span class="option-title">{{ 'ws-admin.export-options.results-format-csv' | translate }}</span>
              </div>
            </mat-radio-button>

            <mat-radio-button value="excel" class="radio-option">
              <div class="radio-content">
                <mat-icon>table_chart</mat-icon>
                <span class="option-title">{{ 'ws-admin.export-options.results-format-excel' | translate }}</span>
              </div>
            </mat-radio-button>
          </mat-radio-group>
        </mat-card-content>
      </mat-card>

      <mat-card class="section-card options-card">
        <mat-card-header>
          <mat-card-title>{{ 'coding-management.download-dialog.options-title' | translate }}</mat-card-title>
        </mat-card-header>
        <mat-card-content>
          <div class="option-item">
            <mat-checkbox [(ngModel)]="includeReplayUrls" class="option-checkbox">
              {{ 'coding-management.download-dialog.include-replay-urls' | translate }}
            </mat-checkbox>
            <p class="option-description">
              {{ 'coding-management.download-dialog.replay-urls-description' | translate }}
            </p>
          </div>
          <div class="option-item">
            <mat-checkbox [(ngModel)]="includeResponseValues" (ngModelChange)="onIncludeResponseValuesChange()"
              class="option-checkbox">
              {{ 'coding-management.download-dialog.include-response-values' | translate }}
            </mat-checkbox>
            <p class="option-description">
              {{ 'coding-management.download-dialog.response-values-description' | translate }}
            </p>
          </div>
          @if (data.hasGeoGebraResponses) {
            <div class="option-item">
              <mat-checkbox [(ngModel)]="includeGeoGebraResponseValues"
                [disabled]="!includeResponseValues || includeGeoGebraFiles"
                class="option-checkbox">
                {{ 'coding-management.download-dialog.include-geogebra-response-values' | translate }}
              </mat-checkbox>
              <p class="option-description">
                {{ 'coding-management.download-dialog.geogebra-response-values-description' | translate }}
              </p>
            </div>
            <div class="option-item">
              <mat-checkbox [(ngModel)]="includeGeoGebraFiles"
                [disabled]="selectedFormat !== 'excel' || !includeResponseValues"
                (ngModelChange)="onIncludeGeoGebraFilesChange()"
                class="option-checkbox">
                {{ 'coding-management.download-dialog.include-geogebra-files' | translate }}
              </mat-checkbox>
              <p class="option-description">
                {{ 'coding-management.download-dialog.geogebra-files-description' | translate }}
              </p>
            </div>
          }
        </mat-card-content>
      </mat-card>

      <mat-card class="notice-card">
        <mat-card-content>
          <div class="notice-content">
            <mat-icon class="notice-icon">info</mat-icon>
            <div class="notice-text">
              <p class="notice-title">{{ 'coding-management.download-dialog.notice-title' | translate }}</p>
              <p class="notice-description">{{ 'coding-management.download-dialog.notice-message' | translate }}</p>
            </div>
          </div>
        </mat-card-content>
      </mat-card>
    </mat-dialog-content>

    <mat-dialog-actions align="end" class="dialog-actions">
      <button mat-button (click)="onCancel()">
        {{ 'common.cancel' | translate }}
      </button>
      <button mat-raised-button color="primary" (click)="onDownload()"
        [disabled]="isDownloadDisabled">
        <mat-icon>download</mat-icon>
        {{ 'coding-management.download-dialog.download-button' | translate }}
      </button>
    </mat-dialog-actions>
  `,
  styles: [`
    ::ng-deep .mat-mdc-dialog-container {
      padding: 0 !important;
    }

    .dialog-title {
      display: flex;
      align-items: center;
      gap: var(--space-compact);
      margin: 0;
      padding: var(--space-lg) var(--space-lg) var(--space-md) var(--space-lg);
      font-size: var(--type-heading);
      font-weight: 500;

      .title-icon {
        color: var(--primary-color, var(--ui-info));
      }
    }

    .dialog-content {
      padding: var(--space-sm) var(--space-lg) var(--space-lg) var(--space-lg);
      max-height: 60vh;
      overflow-y: auto;

      .info-text {
        margin: 0 0 var(--space-roomy) 0;
        padding: var(--space-compact) var(--space-md);
        background-color: color-mix(in srgb, var(--ui-info-accent) 8%, transparent);
        border-left: 4px solid var(--primary-color, var(--ui-info-accent));
        border-radius: var(--radius-sm);
        color: var(--ui-muted);
        font-size: var(--type-label);
        line-height: 1.5;
      }
    }

    .section-card,
    .notice-card {
      margin-bottom: var(--space-md);
      box-shadow: 0px 2px 4px color-mix(in srgb, var(--ui-shadow) 10%, transparent);

      mat-card-header {
        padding: var(--space-md) var(--space-md) var(--space-compact) var(--space-md);
        margin: 0;

        mat-card-title {
          font-size: var(--type-label);
          font-weight: 600;
          margin: 0;
          color: var(--ui-muted);
        }
      }

      mat-card-content {
        padding: var(--space-sm) var(--space-md) var(--space-md) var(--space-md);
        margin: 0;
      }
    }

    .option-item {
      display: flex;
      flex-direction: column;
      gap: var(--space-sm);

      & + .option-item {
        margin-top: var(--space-compact-plus);
      }

      .option-checkbox {
        margin: 0;

        ::ng-deep .mat-mdc-checkbox-label {
          font-size: var(--type-label);
          font-weight: 500;
          color: var(--ui-muted);
        }
      }

      .option-description {
        margin: 0 0 0 var(--space-xl);
        font-size: var(--type-caption);
        color: var(--ui-muted);
        line-height: 1.4;
      }
    }

    .radio-group {
      display: flex;
      flex-direction: column;
      gap: var(--space-sm);
    }

    .format-group {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: var(--space-compact);
    }

    .radio-option {
      margin-bottom: var(--space-xs);

      .radio-content {
        display: flex;
        flex-direction: column;
        gap: var(--space-xs);
        margin-left: var(--space-xs);

        .option-title {
          font-size: var(--type-label);
          font-weight: 500;
          color: var(--ui-muted);
        }

        .option-description {
          font-size: var(--type-caption);
          color: var(--ui-muted);
          margin-left: 0;
        }

        mat-icon {
          font-size: var(--type-heading);
          width: 20px;
          height: 20px;
          margin-right: var(--space-xs);
        }
      }
    }

    .notice-card {
      background-color: color-mix(in srgb, var(--ui-info-accent) 4%, transparent);
      border-left: 4px solid var(--primary-color, var(--ui-info-accent));

      .notice-content {
        display: flex;
        gap: var(--space-compact);
        align-items: flex-start;

        .notice-icon {
          color: var(--primary-color, var(--ui-info));
          font-size: var(--type-heading);
          flex-shrink: 0;
          margin-top: var(--space-2xs);
        }

        .notice-text {
          flex: 1;

          .notice-title {
            margin: 0 0 var(--space-xs) 0;
            font-weight: 600;
            font-size: var(--type-small);
            color: var(--ui-muted);
          }

          .notice-description {
            margin: 0;
            font-size: var(--type-caption);
            color: var(--ui-muted);
            line-height: 1.4;
          }
        }
      }
    }

    .dialog-actions {
      padding: var(--space-compact) var(--space-lg);
      border-top: 1px solid color-mix(in srgb, var(--ui-shadow) 12%, transparent);
      gap: var(--space-sm);

      button {
        min-width: 100px;

        mat-icon {
          margin-right: var(--space-xs-plus);
        }
      }
    }

    .profile-select {
      width: 100%;
    }

    .profile-hint,
    .profile-error {
      margin: 0;
      font-size: var(--type-caption);
    }

    .profile-error {
      color: var(--ui-error);
    }
  `]
})
export class DownloadCodingResultsDialogComponent implements OnInit {
  dialogRef = inject<MatDialogRef<DownloadCodingResultsDialogComponent>>(MatDialogRef);
  protected data = inject<DownloadCodingResultsDialogData>(MAT_DIALOG_DATA);
  private readonly missingsProfileService = inject(MissingsProfileService);
  private readonly changeDetectorRef = inject(ChangeDetectorRef);

  private readonly destroyRef = inject(DestroyRef);

  selectedVersion: 'v1' | 'v2' | 'v3' = 'v1';
  protected selectedFormat: CodingResultsExportFormat = 'csv';
  protected includeReplayUrls: boolean = false;
  protected includeResponseValues: boolean = true;
  protected includeGeoGebraFiles: boolean = false;
  protected includeGeoGebraResponseValues: boolean = false;
  protected missingsProfiles: { label: string; id: number }[] = [];
  selectedMissingsProfileId: number | null = null;
  isLoadingMissingsProfiles = false;
  protected missingsProfilesError = false;
  private hasLoadedMissingsProfiles = false;

  constructor() {
    const data = this.data;

    this.selectedVersion = data.currentVersion;
  }

  ngOnInit(): void {
    this.loadMissingsProfiles();
  }

  get isDownloadDisabled(): boolean {
    return (
      this.isLoadingMissingsProfiles ||
      this.missingsProfilesError ||
      this.selectedMissingsProfileId === null
    );
  }

  onVersionChange(): void {
    this.loadMissingsProfiles();
  }

  private loadMissingsProfiles(): void {
    if (
      this.isLoadingMissingsProfiles ||
      this.hasLoadedMissingsProfiles
    ) {
      return;
    }

    this.missingsProfilesError = false;
    this.isLoadingMissingsProfiles = true;
    this.changeDetectorRef.markForCheck();
    this.missingsProfileService
      .getExportMissingsProfilesOrThrow(this.data.workspaceId).pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: profiles => {
          this.missingsProfiles = profiles.filter(profile => (
            Number.isSafeInteger(profile.id) && profile.id > 0
          ));
          const standard = this.missingsProfiles.find(profile => (
            profile.label === 'IQB-Standard'
          ));
          this.selectedMissingsProfileId = standard?.id ??
            this.missingsProfiles[0]?.id ?? null;
          this.hasLoadedMissingsProfiles = true;
          this.isLoadingMissingsProfiles = false;
          this.changeDetectorRef.markForCheck();
        },
        error: () => {
          this.missingsProfilesError = true;
          this.isLoadingMissingsProfiles = false;
          this.changeDetectorRef.markForCheck();
        }
      });
  }

  protected onIncludeResponseValuesChange(): void {
    this.clearUnsupportedGeoGebraOption();
  }

  protected onSelectedFormatChange(): void {
    this.clearUnsupportedGeoGebraOption();
  }

  protected onIncludeGeoGebraFilesChange(): void {
    this.clearUnsupportedGeoGebraOption();
  }

  private clearUnsupportedGeoGebraOption(): void {
    if (this.selectedFormat !== 'excel' || !this.includeResponseValues || !this.data.hasGeoGebraResponses) {
      this.includeGeoGebraFiles = false;
    }
    if (!this.includeResponseValues || !this.data.hasGeoGebraResponses || this.includeGeoGebraFiles) {
      this.includeGeoGebraResponseValues = false;
    }
  }

  onDownload(): void {
    this.clearUnsupportedGeoGebraOption();
    const missingsProfileId = this.selectedMissingsProfileId;
    if (this.isDownloadDisabled || missingsProfileId === null) {
      return;
    }
    this.dialogRef.close({
      version: this.selectedVersion,
      format: this.selectedFormat,
      includeReplayUrls: this.includeReplayUrls,
      includeResponseValues: this.includeResponseValues,
      includeGeoGebraFiles: this.includeGeoGebraFiles,
      includeGeoGebraResponseValues: this.includeGeoGebraResponseValues,
      missingsProfileId
    });
  }

  protected onCancel(): void {
    this.dialogRef.close();
  }
}
