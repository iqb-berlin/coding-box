import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatAutocomplete } from '@angular/material/autocomplete';
import { MatDialog } from '@angular/material/dialog';
import { By } from '@angular/platform-browser';
import { GermanTranslationsTestingModule } from '../../../testing/german-translations';
import { ConfirmDialogComponent } from '../dialogs/confirm-dialog.component';
import { ConfirmDialogComponent as DeleteDialogComponent } from '../confirm-dialog/confirm-dialog.component';
import { AutocompleteFilterComponent } from './autocomplete-filter/autocomplete-filter.component';
import { LoadingStateComponent } from './loading-state/loading-state.component';
import { FeedbackComponent } from './feedback/feedback.component';
import { ProgressComponent } from './progress/progress.component';
import { SplitViewComponent } from './split-view/split-view.component';
import { StatusBadgeComponent } from './status-badge/status-badge.component';
import { TableRegionComponent } from './table-region/table-region.component';

describe('Shared design system', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [GermanTranslationsTestingModule] });
  });

  it.each([
    {
      dialog: ConfirmDialogComponent,
      data: {
        content: '<b>Text</b>', confirmButtonLabel: 'OK', showCancel: true, alternativeButtonLabel: 'More'
      }
    },
    {
      dialog: DeleteDialogComponent,
      data: {
        message: '<b>Text</b>', confirmButtonText: 'OK', cancelButtonText: 'Cancel', alternativeButtonText: 'More'
      }
    }
  ])('keeps content and all three actions in the intended dialog sections', async ({ dialog, data }) => {
    const ref = TestBed.inject(MatDialog).open<unknown>(dialog, {
      data: { ...data, title: 'Title', alternativeButtonValue: 0 }
    });
    const close = jest.spyOn(ref, 'close');
    await TestBed.inject(ApplicationRef).whenStable();
    const frame = document.querySelector('coding-box-dialog')!;
    expect(frame.querySelector('h2')?.textContent?.trim()).toBe('Title');
    const content = frame.querySelector('mat-dialog-content')!;
    expect(content.querySelector('button')).toBeNull();
    expect(content.textContent?.trim()).toBe('content' in data ? '<b>Text</b>' : 'Text');
    const actions = Array.from(frame.querySelectorAll('mat-dialog-actions button'));
    expect(actions).toHaveLength(3);
    const alternative = actions.find(item => item.textContent?.trim() === 'More') as HTMLButtonElement;
    alternative.click();
    expect(close).toHaveBeenCalledWith(0);
  });

  it('only adds an extra tab stop when a labelled table overflows and disconnects on destroy', async () => {
    const previous = globalThis.ResizeObserver;
    let measure: () => void;
    const disconnect = jest.fn();
    const observe = jest.fn();
    globalThis.ResizeObserver = jest.fn().mockImplementation(callback => {
      measure = callback;
      return { observe, disconnect };
    });
    try {
      const fixture = TestBed.createComponent(TableRegionComponent);
      fixture.componentRef.setInput('label', 'Data');
      const host: HTMLElement = fixture.nativeElement;
      Object.defineProperty(host, 'scrollWidth', { configurable: true, value: 400 });
      Object.defineProperty(host, 'clientWidth', { configurable: true, value: 360 });
      fixture.detectChanges();
      await fixture.whenStable();
      expect(host.getAttribute('aria-label')).toBe('Data');
      expect(host.tabIndex).toBe(0);
      expect(observe).toHaveBeenCalledWith(host);
      Object.defineProperty(host, 'clientWidth', { value: 420 });
      measure!();
      await fixture.whenStable();
      expect(host.hasAttribute('tabindex')).toBe(false);
      disconnect.mockClear();
      fixture.destroy();
      expect(disconnect).toHaveBeenCalled();
    } finally {
      globalThis.ResizeObserver = previous;
    }
  });

  it('keeps the selected occurrence of duplicate suggestions when earlier options are filtered out', () => {
    const fixture = TestBed.createComponent(AutocompleteFilterComponent);
    fixture.componentRef.setInput('label', 'Code');
    fixture.componentRef.setInput('options', ['P001', 'Q002', 'Q002']);
    fixture.componentRef.setInput('value', '');
    fixture.detectChanges();
    const panel = fixture.debugElement.query(By.directive(MatAutocomplete)).injector.get(MatAutocomplete);
    panel.options.last.select();

    fixture.componentRef.setInput('options', ['Q002', 'Q002']);
    fixture.detectChanges();
    expect(panel.options.map(option => option.selected)).toEqual([false, true]);
  });

  it('keeps the input value and announces the validation hint until corrected', async () => {
    const fixture = TestBed.createComponent(AutocompleteFilterComponent);
    fixture.componentRef.setInput('label', 'Code');
    fixture.componentRef.setInput('options', ['x', 'x']);
    fixture.componentRef.setInput('value', '[');
    fixture.componentRef.setInput('errorText', 'Invalid');
    const changed = jest.fn();
    fixture.componentInstance.valueChange.subscribe(changed);
    fixture.detectChanges();
    await fixture.whenStable();
    // The autocomplete value accessor schedules its write after NgModel has settled.
    await Promise.resolve();
    const host: HTMLElement = fixture.nativeElement;
    const input = host.querySelector('input')!;
    expect(input.value).toBe('[');
    expect(host.querySelector('mat-error')?.textContent?.trim()).toBe('Invalid');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    input.value = 'x';
    input.dispatchEvent(new Event('input'));
    expect(changed).toHaveBeenCalledWith('x');
    fixture.componentRef.setInput('errorText', '');
    await fixture.whenStable();
    expect(host.querySelector('mat-error')).toBeNull();
    expect(input.getAttribute('aria-invalid')).not.toBe('true');
  });

  it('reserves assertive feedback for errors and hides decorative icons', () => {
    const fixture = TestBed.createComponent(FeedbackComponent);
    const host: HTMLElement = fixture.nativeElement;
    for (const kind of ['empty', 'error', 'info', 'warning']) {
      fixture.componentRef.setInput('kind', kind);
      fixture.detectChanges();
      expect(host.getAttribute('role')).toBe(kind === 'error' ? 'alert' : 'status');
      expect(host.querySelector('mat-icon')?.getAttribute('aria-hidden')).toBe('true');
    }
  });

  it('can leave the visible detail to an existing live region and switch announcement priority', () => {
    const fixture = TestBed.createComponent(FeedbackComponent);
    const host: HTMLElement = fixture.nativeElement;
    fixture.componentRef.setInput('kind', 'error');
    for (const [mode, role] of [['off', null], ['polite', 'status'], ['assertive', 'alert'], ['auto', 'alert']]) {
      fixture.componentRef.setInput('announce', mode);
      fixture.detectChanges();
      expect(host.getAttribute('role')).toBe(role);
    }
  });

  it('does not turn a static badge into a live announcement', () => {
    const fixture = TestBed.createComponent(StatusBadgeComponent);
    const host: HTMLElement = fixture.nativeElement;
    fixture.detectChanges();
    expect(host.querySelector('mat-icon')).toBeNull();
    fixture.componentRef.setInput('tone', 'warning');
    fixture.componentRef.setInput('icon', 'warning');
    fixture.detectChanges();
    expect(host.getAttribute('data-tone')).toBe('warning');
    expect(host.hasAttribute('role')).toBe(false);
    expect(host.querySelector('mat-icon')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('distinguishes unknown progress from a known zero and names the progress bar', () => {
    const fixture = TestBed.createComponent(ProgressComponent);
    fixture.componentRef.setInput('label', 'Import');
    fixture.detectChanges();
    const bar = fixture.nativeElement.querySelector('mat-progress-bar') as HTMLElement;
    expect(bar.getAttribute('aria-label')).toBe('Import');
    expect(bar.hasAttribute('aria-valuenow')).toBe(false);
    for (const percent of [0, 60, 100]) {
      fixture.componentRef.setInput('percent', percent);
      fixture.detectChanges();
      expect(bar.getAttribute('aria-valuenow')).toBe(String(percent));
    }
    for (const percent of [null, undefined, Number.NaN]) {
      fixture.componentRef.setInput('percent', percent);
      fixture.detectChanges();
      expect(bar.hasAttribute('aria-valuenow')).toBe(false);
    }
    for (const [percent, expected] of [[-1, 0], [101, 100]]) {
      fixture.componentRef.setInput('percent', percent);
      fixture.detectChanges();
      expect(bar.getAttribute('aria-valuenow')).toBe(String(expected));
    }
  });

  it('stops resizing if the side panel disappears before pointer release', () => {
    const fixture = TestBed.createComponent(SplitViewComponent);
    fixture.componentRef.setInput('label', 'Breite');
    fixture.componentRef.setInput('panelId', 'details');
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    const start = () => {
      const separator = host.querySelector<HTMLElement>('[role="separator"]')!;
      separator.setPointerCapture = jest.fn();
      separator.dispatchEvent(new MouseEvent('pointerdown', { clientX: 300 }));
      fixture.detectChanges();
      expect(host.classList.contains('resizing')).toBe(true);
      return separator;
    };
    start();
    fixture.componentRef.setInput('showPanel', false);
    fixture.detectChanges();
    expect(host.classList.contains('resizing')).toBe(false);
    expect(host.querySelector('[role="separator"]')).toBeNull();
    fixture.componentRef.setInput('showPanel', true);
    fixture.detectChanges();
    start().dispatchEvent(new MouseEvent('pointercancel'));
    fixture.detectChanges();
    expect(host.classList.contains('resizing')).toBe(false);
  });

  it('announces loading only once', () => {
    const fixture = TestBed.createComponent(LoadingStateComponent);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    expect(host.getAttribute('role')).toBe('status');
    expect(host.querySelector('mat-spinner')?.getAttribute('aria-hidden')).toBe('true');
  });
});
