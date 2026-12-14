import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateModule } from '@ngx-translate/core';
import { Subject, of, throwError } from 'rxjs';
import { AppService } from '../../../core/services/app.service';
import { SessionRecoveryService } from '../../../core/services/session-recovery.service';
import { TestPersonCodingService } from '../../services/test-person-coding.service';
import { ManualCodingTrainingFacade } from './manual-coding-training.facade';

describe('ManualCodingTrainingFacade', () => {
  function setup() {
    const app = { selectedWorkspaceId: 5, selectedWorkspaceId$: new Subject<number>() };
    const recovery = { restore$: new Subject<void>(), peekDraft: jest.fn() };
    const snackBar = { open: jest.fn() };
    const generate = jest.fn();
    TestBed.configureTestingModule({
      imports: [TranslateModule.forRoot()],
      providers: [
        ManualCodingTrainingFacade,
        { provide: AppService, useValue: app },
        { provide: SessionRecoveryService, useValue: recovery },
        { provide: MatSnackBar, useValue: snackBar },
        { provide: TestPersonCodingService, useValue: { generateCoderTrainingPackages: generate } }
      ]
    });
    const training = TestBed.inject(ManualCodingTrainingFacade);
    const generated = jest.fn();
    training.generated$.subscribe(generated);
    return {
      app, recovery, snackBar, generate, training, generated
    };
  }

  const data = { selectedCoders: [{ id: 2, name: 'A' }], variableConfigs: [] };

  it('only restores an edit draft with a training in the active workspace', () => {
    const { training, recovery } = setup();
    const draft = { workspaceId: 5, mode: 'edit', editTraining: { id: 7 } };
    recovery.peekDraft.mockReturnValueOnce({ ...draft, workspaceId: 6 })
      .mockReturnValueOnce({ ...draft, editTraining: null }).mockReturnValueOnce(draft);
    recovery.restore$.next();
    expect(training.visible()).toBe(false);
    recovery.restore$.next();
    expect(training.visible()).toBe(false);
    recovery.restore$.next();
    expect(training.editTraining()).toEqual(draft.editTraining);
    training.open();
    expect(training.visible()).toBe(true);
    expect(training.editTraining()).toBeNull();
  });

  it('keeps the editor on failure and requests a refresh once after a successful retry', () => {
    const {
      training, generate, snackBar, generated
    } = setup();
    generate.mockReturnValueOnce(throwError(() => new Error('failed'))).mockReturnValueOnce(of([{ responses: [] }]));
    training.open();
    training.start(data);
    expect(training.visible()).toBe(true);
    expect(generated).not.toHaveBeenCalled();
    training.start(data);
    expect(generate).toHaveBeenCalledWith(5, data.selectedCoders, data.variableConfigs);
    expect(training.visible()).toBe(false);
    expect(generated).toHaveBeenCalledTimes(1);
    expect(snackBar.open).toHaveBeenCalledTimes(2);
  });

  it('closes the old draft and ignores a late completion even after returning to the workspace', () => {
    const {
      training, generate, app, generated, snackBar
    } = setup();
    const pending = new Subject<never[]>();
    generate.mockReturnValueOnce(pending);
    training.open();
    training.start(data);
    app.selectedWorkspaceId = 6;
    app.selectedWorkspaceId$.next(6);
    expect(training.visible()).toBe(false);
    app.selectedWorkspaceId = 5;
    app.selectedWorkspaceId$.next(5);
    training.open();
    pending.next([]);
    expect(training.visible()).toBe(true);
    expect(generated).not.toHaveBeenCalled();
    expect(snackBar.open).not.toHaveBeenCalled();
  });
});
