import { TestBed } from '@angular/core/testing';
import { TranslateModule } from '@ngx-translate/core';
import { TrainingDiscussionEditorComponent } from './training-discussion-editor.component';

it('only consumes page keys when the read-only comment scrolls', () => {
  TestBed.configureTestingModule({ imports: [TrainingDiscussionEditorComponent, TranslateModule.forRoot()] });
  const fixture = TestBed.createComponent(TrainingDiscussionEditorComponent);
  fixture.componentRef.setInput('editable', false);
  fixture.componentRef.setInput('view', {
    code: '1', score: 1, notes: 'First line\nLast line', source: 'manual', saving: false, error: ''
  });
  fixture.detectChanges();

  const comment: HTMLElement = fixture.nativeElement.querySelector('.discussion-comment');
  const press = (key: string) => {
    const event = new KeyboardEvent('keydown', { key, cancelable: true });
    comment.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(press('PageDown')).toBe(false);
  Object.defineProperty(comment, 'clientHeight', { value: 120 });
  expect(press('PageDown')).toBe(true);
  expect(comment.scrollTop).toBe(120);
  expect(press('PageUp')).toBe(true);
  expect(comment.scrollTop).toBe(0);
});
