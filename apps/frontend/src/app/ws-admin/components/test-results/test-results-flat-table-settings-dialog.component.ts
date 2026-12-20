import { TranslateModule } from '@ngx-translate/core';
import { Component, ChangeDetectionStrategy, inject } from '@angular/core';
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef
} from '@angular/material/dialog';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';

export type TestResultsFlatTableSettingsDialogData = {
  audioLowThreshold: number;
  shortProcessingThresholdMs: number;
  longLoadingThresholdMs: number;
  focusLostThresholdMs: number;
  sessionSpanThresholdMs: number;
  repeatedStartThreshold: number;
  processingDurationMin: string;
  processingDurationMax: string;
  sessionBrowsersAllowlist: string[];
  sessionOsAllowlist: string[];
  sessionScreensAllowlist: string[];
  availableSessionBrowsers: string[];
  availableSessionOs: string[];
  availableSessionScreens: string[];
};

export type TestResultsFlatTableSettingsDialogResult = {
  audioLowThreshold: number;
  shortProcessingThresholdMs: number;
  longLoadingThresholdMs: number;
  focusLostThresholdMs: number;
  sessionSpanThresholdMs: number;
  repeatedStartThreshold: number;
  processingDurationMin: string;
  processingDurationMax: string;
  sessionBrowsersAllowlist: string[];
  sessionOsAllowlist: string[];
  sessionScreensAllowlist: string[];
};

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-test-results-flat-table-settings-dialog',
  standalone: true,
  imports: [TranslateModule,
    FormsModule,
    MatDialogModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule
  ],
  templateUrl: './test-results-flat-table-settings-dialog.component.html',
  styles: [`
    label {
      display: block;
      font-weight: 500;
      margin-bottom: var(--space-xs-plus);
    }

    .threshold {
      width: 100%;
      margin-bottom: var(--ws-gap);
    }

    .duration-range {
      display: grid;
      gap: var(--ws-gap);
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr));
      margin-bottom: var(--ws-gap);
    }

    mat-hint {
      white-space: normal;
      overflow-wrap: anywhere;
      line-height: 1.4;
    }
  `]
})
export class TestResultsFlatTableSettingsDialogComponent {
  private dialogRef = inject<MatDialogRef<TestResultsFlatTableSettingsDialogComponent, TestResultsFlatTableSettingsDialogResult | undefined>>(MatDialogRef);
  data = inject<TestResultsFlatTableSettingsDialogData>(MAT_DIALOG_DATA);

  protected audioLowThreshold: number;
  protected shortProcessingThresholdMs: number;
  protected longLoadingThresholdMs: number;
  protected focusLostThresholdMs: number;
  protected sessionSpanThresholdMs: number;
  protected repeatedStartThreshold: number;
  protected processingDurationMin: string;
  protected processingDurationMax: string;
  protected sessionBrowsersAllowlist: string[];
  protected sessionOsAllowlist: string[];
  protected sessionScreensAllowlist: string[];
  protected availableSessionBrowsers: string[];
  protected availableSessionOs: string[];
  protected availableSessionScreens: string[];

  constructor() {
    const data = this.data;

    this.audioLowThreshold = Number(data.audioLowThreshold ?? 0.9);
    this.shortProcessingThresholdMs = Number(
      data.shortProcessingThresholdMs ?? 60000
    );
    this.longLoadingThresholdMs = Number(data.longLoadingThresholdMs ?? 5000);
    this.focusLostThresholdMs = Number(data.focusLostThresholdMs ?? 300000);
    this.sessionSpanThresholdMs = Number(
      data.sessionSpanThresholdMs ?? 86400000
    );
    this.repeatedStartThreshold = Number(data.repeatedStartThreshold ?? 2);
    this.processingDurationMin = String(data.processingDurationMin ?? '00:00');
    this.processingDurationMax = String(data.processingDurationMax ?? '99:59');
    this.sessionBrowsersAllowlist = Array.isArray(data.sessionBrowsersAllowlist) ?
      data.sessionBrowsersAllowlist :
      [];
    this.sessionOsAllowlist = Array.isArray(data.sessionOsAllowlist) ?
      data.sessionOsAllowlist :
      [];
    this.sessionScreensAllowlist = Array.isArray(data.sessionScreensAllowlist) ?
      data.sessionScreensAllowlist :
      [];
    this.availableSessionBrowsers = Array.isArray(data.availableSessionBrowsers) ?
      data.availableSessionBrowsers :
      [];
    this.availableSessionOs = Array.isArray(data.availableSessionOs) ?
      data.availableSessionOs :
      [];
    this.availableSessionScreens = Array.isArray(data.availableSessionScreens) ?
      data.availableSessionScreens :
      [];
  }

  protected close(): void {
    this.dialogRef.close(undefined);
  }

  protected save(): void {
    const parsed = Number(this.audioLowThreshold);
    const shortParsed = Number(this.shortProcessingThresholdMs);
    const longParsed = Number(this.longLoadingThresholdMs);
    const focusParsed = Number(this.focusLostThresholdMs);
    const sessionSpanParsed = Number(this.sessionSpanThresholdMs);
    const repeatedStartParsed = Number(this.repeatedStartThreshold);
    this.dialogRef.close({
      audioLowThreshold: Number.isFinite(parsed) ? parsed : 0.9,
      shortProcessingThresholdMs: Number.isFinite(shortParsed) ?
        shortParsed :
        60000,
      longLoadingThresholdMs: Number.isFinite(longParsed) ? longParsed : 5000,
      focusLostThresholdMs: Number.isFinite(focusParsed) ?
        focusParsed :
        300000,
      sessionSpanThresholdMs: Number.isFinite(sessionSpanParsed) ?
        sessionSpanParsed :
        86400000,
      repeatedStartThreshold: Number.isFinite(repeatedStartParsed) ?
        Math.max(2, Math.round(repeatedStartParsed)) :
        2,
      processingDurationMin: String(this.processingDurationMin ?? ''),
      processingDurationMax: String(this.processingDurationMax ?? ''),
      sessionBrowsersAllowlist: Array.isArray(this.sessionBrowsersAllowlist) ?
        this.sessionBrowsersAllowlist :
        [],
      sessionOsAllowlist: Array.isArray(this.sessionOsAllowlist) ?
        this.sessionOsAllowlist :
        [],
      sessionScreensAllowlist: Array.isArray(this.sessionScreensAllowlist) ?
        this.sessionScreensAllowlist :
        []
    });
  }
}
