import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { Subject } from 'rxjs';
import { AuthSessionState } from '../../../core/services/auth-session-state.service';
import { SessionRecoveryService } from '../../../core/services/session-recovery.service';
import { GermanTranslationsTestingModule } from '../../../../testing/german-translations';
import { CodingJobCommentDialogComponent } from './coding-job-comment-dialog.component';

describe('CodingJobCommentDialogComponent', () => {
  it.each(['owner', 'other'])('recovers unsaved edits only for the same account on return as %s', async account => {
    const key = 'coding-job-comment:1:100';
    const closing = new Subject<void>();
    const save = jest.fn();
    TestBed.configureTestingModule({
      imports: [CodingJobCommentDialogComponent, GermanTranslationsTestingModule],
      providers: [
        { provide: MatDialogRef, useValue: { beforeClosed: () => closing } },
        { provide: MAT_DIALOG_DATA, useValue: { comment: 'saved', draftKey: key, save } }
      ]
    });
    const recovery = TestBed.inject(SessionRecoveryService);
    const session = TestBed.inject(AuthSessionState);
    const open = async (sub: string) => {
      session.establish({ sub });
      recovery.setOwnerId(sub);
      const fixture = TestBed.createComponent(CodingJobCommentDialogComponent);
      fixture.detectChanges();
      await fixture.whenStable();
      const root: HTMLElement = fixture.nativeElement;
      return { fixture, input: root.querySelector('textarea')! };
    };
    const first = await open('owner');
    recovery.captureRegisteredDrafts();
    expect(recovery.peekDraft(key)).toBeNull();
    first.input.value = 'draft';
    first.input.dispatchEvent(new Event('input'));
    recovery.captureRegisteredDrafts();
    session.clear();
    closing.next();
    first.fixture.destroy();
    expect(recovery.peekDraft(key)).toBe('draft');

    const second = await open(account);
    expect(second.input.value).toBe(account === 'owner' ? 'draft' : 'saved');
    expect(save).not.toHaveBeenCalled();
    closing.next();
    recovery.captureRegisteredDrafts();
    expect(recovery.peekDraft(key)).toBeNull();
  });

  it('keeps the dialog open during a pending save and prevents duplicate writes', async () => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const save = jest.fn().mockReturnValue(pending);
    const dialogRef = { close: jest.fn(), disableClose: false };
    await TestBed.configureTestingModule({
      imports: [CodingJobCommentDialogComponent, GermanTranslationsTestingModule],
      providers: [
        { provide: MatDialogRef, useValue: dialogRef },
        { provide: MAT_DIALOG_DATA, useValue: { comment: '', save } }
      ]
    }).compileComponents();
    const fixture = TestBed.createComponent(CodingJobCommentDialogComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    const input = root.querySelector('textarea')!;
    input.value = 'Test';
    input.dispatchEvent(new Event('input'));
    const [cancel, confirm] = Array.from(root.querySelectorAll('button'));
    confirm.click();
    confirm.click();
    fixture.detectChanges();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('Test');
    expect(dialogRef.disableClose).toBe(true);
    expect(input.readOnly).toBe(true);
    expect(cancel.disabled).toBe(true);
    expect(confirm.disabled).toBe(true);
    expect(dialogRef.close).not.toHaveBeenCalled();
    finish();
    await pending;
    expect(dialogRef.close).toHaveBeenCalledTimes(1);
  });
});
