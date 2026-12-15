import {
  DestroyRef, Injectable, computed, inject, signal
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { firstValueFrom } from 'rxjs';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import { AppService } from '../../../core/services/app.service';
import { TestPersonCodingService } from '../../services/test-person-coding.service';
import { getExternalCodingFileType } from '../../../../../../../api-dto/coding/external-coding-import.dto';
import { ExternalCodingImportResultDto } from '../../../../../../../api-dto/coding/external-coding-import-result.dto';
import { ImportComparisonDialogComponent, ImportComparisonData } from '../import-comparison-dialog/import-comparison-dialog.component';
import { CodingImportFormatDialogComponent, CodingImportFormatDialogData, CodingImportFormatDialogResult } from './coding-import-format-dialog.component';
import { detectCodingImportFormat } from './coding-import-file';

type ImportState =
  | { status: 'idle' | 'selecting' }
  | { status: 'processing'; progress: number; message: string }
  | { status: 'error'; message: string; error: string };

/** One import attempt, scoped to the manual coding view and its workspace. */
@Injectable()
export class ManualCodingImportFacade {
  private readonly uiTranslate = injectUiTranslator();

  private readonly destroyRef = inject(DestroyRef);
  private readonly appService = inject(AppService);
  private readonly testPersonCodingService = inject(TestPersonCodingService);
  private readonly dialog = inject(MatDialog);
  private readonly snackBar = inject(MatSnackBar);
  private readonly state = signal<ImportState>({ status: 'idle' });
  readonly progress = this.state.asReadonly();
  readonly isImporting = computed(() => ['selecting', 'processing'].includes(this.state().status));
  private controller?: AbortController;

  constructor() {
    this.destroyRef.onDestroy(() => this.cancel());
    let workspaceId = this.appService.selectedWorkspaceId;
    this.appService.selectedWorkspaceId$?.pipe(takeUntilDestroyed()).subscribe(id => {
      if (id !== workspaceId) { this.cancel(); workspaceId = id; }
    });
  }

  cancel(): void {
    this.controller?.abort();
    this.controller = undefined;
    this.state.set({ status: 'idle' });
  }

  async selectFile(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    input.value = '';
    if (!file) {
      this.showError(this.uiTranslate('coding-management-manual.errors.no-file-selected'));
    } else if (!getExternalCodingFileType(file.name)) {
      this.showError(this.uiTranslate('coding-management-manual.errors.invalid-file-type'));
    } else {
      await this.importFile(file);
    }
  }

  async importFile(file: File): Promise<void> {
    this.cancel();
    const workspaceId = this.appService.selectedWorkspaceId;
    if (!workspaceId) {
      this.showError(this.uiTranslate('coding-management-manual.errors.no-workspace-selected'));
      return;
    }
    const controller = new AbortController();
    const abortSignal = controller.signal;
    this.controller = controller;
    const isCurrent = () => this.controller === controller && !abortSignal.aborted && !this.destroyRef.destroyed &&
      workspaceId === this.appService.selectedWorkspaceId;
    this.state.set({ status: 'selecting' });

    try {
      const detection = await detectCodingImportFormat(this.uiTranslate, file);
      if (!isCurrent()) return;
      const options = await this.selectFormat(detection, abortSignal);
      if (!options || !isCurrent()) return;

      this.state.set({
        status: 'processing',
        progress: 10,
        message: this.uiTranslate('coding-management-manual.progress.file-processing')
      });
      const fileData = await this.fileToBase64(file, abortSignal);
      if (!isCurrent()) return;
      const result = await this.testPersonCodingService.importExternalCodingWithProgress(
        workspaceId,
        {
          ...options, file: fileData, fileName: file.name, previewOnly: true
        },
        (progress, message) => {
          if (isCurrent()) this.state.set({ status: 'processing', progress, message });
        },
        abortSignal
      );
      if (!isCurrent()) return;
      if (!result) throw new Error(this.uiTranslate('ui-text.manual-coding-import.incomplete'));
      this.showPreview(result, {
        ...options, workspaceId, fileData, fileName: file.name
      });
    } catch (error) {
      if (!isCurrent()) return;
      const message = this.uiTranslate('coding-management-manual.errors.import-failed');
      const detail = error instanceof Error ? error.message : message;
      this.state.set({ status: 'error', message, error: detail });
      this.showError(this.uiTranslate('ui-text.manual-coding-import.failed', { error: detail }));
    } finally {
      if (this.controller === controller) {
        this.controller = undefined;
        if (this.isImporting()) this.state.set({ status: 'idle' });
      }
    }
  }

  private async selectFormat(data: CodingImportFormatDialogData, abortSignal: AbortSignal) {
    const dialog = this.dialog.open<CodingImportFormatDialogComponent, CodingImportFormatDialogData, CodingImportFormatDialogResult | undefined>(
      CodingImportFormatDialogComponent, { width: '720px', maxWidth: '95vw', data }
    );
    const close = () => dialog.close();
    abortSignal.addEventListener('abort', close, { once: true });
    try {
      return await firstValueFrom(dialog.afterClosed().pipe(takeUntilDestroyed(this.destroyRef)));
    } finally {
      abortSignal.removeEventListener('abort', close);
    }
  }

  private showPreview(
    result: ExternalCodingImportResultDto,
    source: CodingImportFormatDialogResult & { workspaceId: number; fileData: string; fileName: string }
  ): void {
    this.dialog.open<ImportComparisonDialogComponent, ImportComparisonData>(ImportComparisonDialogComponent, {
      width: '95vw',
      maxWidth: '95vw',
      height: '90vh',
      data: { ...result, ...source, isPreview: true }
    });
    this.showSuccess(this.uiTranslate('coding-management-manual.success.preview-completed', {
      updatedRows: result.updatedRows, processedRows: result.processedRows
    }));
    if (result.errors?.length) {
      this.showError(this.uiTranslate('ui-text.manual-coding-import.warnings', { count: result.errors.length }));
    }
  }

  private fileToBase64(file: File, abortSignal: AbortSignal): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      const abort = (): void => { reader.abort(); reject(new Error('Import cancelled')); };
      abortSignal.addEventListener('abort', abort, { once: true });
      const cleanup = (): void => abortSignal.removeEventListener('abort', abort);
      reader.onload = () => { cleanup(); resolve((reader.result as string).split(',')[1]); };
      reader.onerror = error => { cleanup(); reject(error); };
      reader.onabort = () => { cleanup(); reject(new Error('Import cancelled')); };
      if (abortSignal.aborted) { abort(); return; }
      reader.readAsDataURL(file);
    });
  }

  private showError(message: string): void {
    this.snackBar.open(message, this.uiTranslate('deferred-view.close'), {
      duration: 5000,
      panelClass: ['error-snackbar']
    });
  }

  private showSuccess(message: string): void {
    this.snackBar.open(message, this.uiTranslate('deferred-view.close'), {
      duration: 5000,
      panelClass: ['success-snackbar']
    });
  }
}
