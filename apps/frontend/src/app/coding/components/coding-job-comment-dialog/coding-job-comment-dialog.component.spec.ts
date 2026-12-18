import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { GermanTranslationsTestingModule } from '../../../../testing/german-translations';
import { CodingJobCommentDialogComponent } from './coding-job-comment-dialog.component';

describe('CodingJobCommentDialogComponent', () => {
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
