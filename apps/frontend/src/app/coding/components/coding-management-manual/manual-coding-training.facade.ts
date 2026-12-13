import {
  DestroyRef, Injectable, computed, inject, signal
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Subject, startWith } from 'rxjs';
import { AppService } from '../../../core/services/app.service';
import { SessionRecoveryService } from '../../../core/services/session-recovery.service';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import { takeUntilWorkspaceChanged } from '../../../shared/utils/workspace-request.operator';
import type { CoderTraining } from '../../models/coder-training.model';
import type { Coder } from '../../models/coder.model';
import { TestPersonCodingService } from '../../services/test-person-coding.service';
import { CODER_TRAINING_RECOVERY_KEY, CoderTrainingRecoveryDraft, VariableConfig } from '../coder-training/coder-training.models';

@Injectable()
export class ManualCodingTrainingFacade {
  private readonly app = inject(AppService);
  private readonly recovery = inject(SessionRecoveryService);
  private readonly coding = inject(TestPersonCodingService);
  private readonly snackBar = inject(MatSnackBar);
  private readonly translate = injectUiTranslator();
  private readonly destroyRef = inject(DestroyRef);
  private readonly editor = signal<{ training: CoderTraining | null } | null>(null);
  private readonly generated = new Subject<void>();

  readonly generated$ = this.generated.asObservable();
  readonly visible = computed(() => this.editor() !== null);
  readonly editTraining = computed(() => this.editor()?.training ?? null);

  constructor() {
    this.recovery.restore$.pipe(startWith(undefined), takeUntilDestroyed()).subscribe(() => {
      const draft = this.recovery.peekDraft<CoderTrainingRecoveryDraft>(CODER_TRAINING_RECOVERY_KEY);
      if (!draft || draft.workspaceId !== this.app.selectedWorkspaceId) return;
      if (draft.mode === 'edit' && !draft.editTraining) return;
      this.open(draft.mode === 'edit' ? draft.editTraining : null);
    });
    this.app.selectedWorkspaceId$.pipe(takeUntilDestroyed()).subscribe(() => this.close());
    this.destroyRef.onDestroy(() => this.generated.complete());
  }

  open(training: CoderTraining | null = null): void {
    this.editor.set({ training });
  }

  close(): void {
    this.editor.set(null);
  }

  start(data: { selectedCoders: Coder[]; variableConfigs: VariableConfig[] }): void {
    const workspaceId = this.app.selectedWorkspaceId;
    this.coding.generateCoderTrainingPackages(workspaceId, data.selectedCoders, data.variableConfigs).pipe(
      takeUntilWorkspaceChanged(this.app, workspaceId), takeUntilDestroyed(this.destroyRef)
    ).subscribe({
      next: packages => {
        const totalResponses = packages.reduce((total, pkg) => total + pkg.responses.length, 0);
        const message = this.translate('ui-text.coding-management-manual.training-generated', {
          length: packages.length, totalResponses
        });
        this.snackBar.open(message, this.translate('deferred-view.close'), { duration: 5000, panelClass: ['success-snackbar'] });
        this.close();
        this.generated.next();
      },
      error: () => this.snackBar.open(
        this.translate('ui-text.coding-management-manual.training-generation-failed'),
        this.translate('deferred-view.close'),
        { duration: 5000, panelClass: ['error-snackbar'] }
      )
    });
  }
}
