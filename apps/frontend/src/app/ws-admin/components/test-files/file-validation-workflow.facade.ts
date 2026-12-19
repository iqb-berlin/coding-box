import {
  DestroyRef, Injectable, inject, signal
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateService } from '@ngx-translate/core';
import {
  EMPTY, Observable, Subscription, catchError, defer, finalize, of, switchMap, take, tap, timer
} from 'rxjs';
import type { FileValidationResultDto } from '../../../../../../../api-dto/files/file-validation-result.dto';
import { AppService } from '../../../core/services/app.service';
import { ConfirmDialogComponent } from '../../../shared/dialogs/confirm-dialog.component';
import { FileService } from '../../../shared/services/file/file.service';
import { ValidationService } from '../../../shared/services/validation/validation.service';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import { takeUntilWorkspaceChanged } from '../../../shared/utils/workspace-request.operator';
import { FilesValidationDialogComponent } from '../files-validation-result/files-validation.component';
import { FileValidationProgressFacade } from './file-validation-progress.facade';

@Injectable()
export class FileValidationWorkflowFacade {
  private readonly app = inject(AppService);
  private readonly backend = inject(ValidationService);
  private readonly files = inject(FileService);
  private readonly dialog = inject(MatDialog);
  private readonly snackBar = inject(MatSnackBar);
  private readonly translate = inject(TranslateService);
  private readonly uiTranslate = injectUiTranslator();
  private readonly destroyRef = inject(DestroyRef);
  private readonly progress = inject(FileValidationProgressFacade);
  private readonly validating = signal(false);
  private readonly creating = signal(false);
  private pending?: Subscription;

  readonly isValidating = this.validating.asReadonly();
  readonly isCreating = this.creating.asReadonly();

  validate(reload: () => void): void {
    if (this.validating() || this.creating()) return;
    // A manual retry supersedes any delayed repeat from the previous run.
    this.pending?.unsubscribe();
    const workspaceId = this.app.selectedWorkspaceId;
    this.validating.set(true);
    this.progress.start(this.uiTranslate('ui-text.files-validation.checking-changes'));

    this.pending = defer(() => this.backend.createValidationTask(workspaceId, 'testFiles')).pipe(
      switchMap(task => this.progress.watch(workspaceId, task)),
      switchMap(task => {
        if (task.status === 'failed') throw new Error(task.error || this.uiTranslate('ui-text.files-validation.validation-failed'));
        this.progress.finish(task.progress_message);
        return this.backend.getValidationResults(workspaceId, task.id);
      }),
      take(1),
      finalize(() => this.validating.set(false)),
      switchMap(result => {
        this.validating.set(false);
        if (result === true) return EMPTY;
        if (!result || typeof result !== 'object' || !('testTakersFound' in result)) {
          throw new Error('Invalid validation result');
        }
        return this.handleResult(result as FileValidationResultDto, workspaceId, reload);
      }),
      takeUntilWorkspaceChanged(this.app, workspaceId),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe({
      error: () => this.showError(this.translate.instant('ws-admin.validation-failed'))
    });
  }

  private handleResult(result: FileValidationResultDto, workspaceId: number, reload: () => void): Observable<unknown> {
    if (result.testTakersFound) return this.showResults(result, workspaceId, reload);
    return this.dialog.open(ConfirmDialogComponent, {
      width: '400px',
      data: {
        title: this.uiTranslate('ui-text.test-files.no-test-takers-title'),
        content: this.uiTranslate('ui-text.test-files.create-test-takers-question'),
        confirmButtonLabel: this.uiTranslate('process-overview.values.yes'),
        showCancel: true
      }
    }).afterClosed().pipe(
      take(1),
      switchMap(confirmed => {
        if (confirmed === true) return this.createTestTakers(workspaceId, reload);
        this.snackBar.open(this.uiTranslate('ui-text.test-files.no-test-takers'), 'OK', { duration: 3000 });
        return this.showResults(result, workspaceId, reload);
      })
    );
  }

  private createTestTakers(workspaceId: number, reload: () => void): Observable<unknown> {
    this.creating.set(true);
    return defer(() => this.files.createDummyTestTakerFile(workspaceId)).pipe(
      take(1),
      catchError(() => of(false)),
      finalize(() => this.creating.set(false)),
      switchMap(success => {
        if (!success) {
          this.showError(this.uiTranslate('ui-text.test-files.test-takers-create-failed'));
          return EMPTY;
        }
        this.snackBar.open(this.uiTranslate('ui-text.test-files.test-takers-created'), 'OK', { duration: 3000 });
        reload();
        return timer(1000).pipe(tap(() => this.validate(reload)));
      })
    );
  }

  private showResults(result: FileValidationResultDto, workspaceId: number, reload: () => void): Observable<unknown> {
    const validationResults = (result.validationResults || []).filter(entry => !!entry?.testTaker);
    if (!result.testTakersFound && !validationResults.length) return EMPTY;
    return this.dialog.open(FilesValidationDialogComponent, {
      width: '90%',
      maxWidth: '1400px',
      maxHeight: '95vh',
      panelClass: 'validation-dialog-container',
      data: {
        validationResults,
        filteredTestTakers: result.filteredTestTakers,
        duplicateTestTakers: result.duplicateTestTakers,
        unusedTestFiles: result.unusedTestFiles,
        geogebra: result.geogebra,
        workspaceId
      }
    }).afterClosed().pipe(tap(changed => {
      if (changed) reload();
    }));
  }

  private showError(message: string): void {
    this.snackBar.open(message, this.translate.instant('error.error_title'), { duration: 3000 });
  }
}
