import { TestBed } from '@angular/core/testing';
import { MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import {
  EMPTY, of, Subject, throwError
} from 'rxjs';
import { GermanTranslationsTestingModule } from '../../../../testing/german-translations';
import { WorkspaceService } from '../../../workspace/services/workspace.service';
import { TestResultService } from '../../../shared/services/test-result/test-result.service';
import { TestTakerSelectionService } from './test-taker-selection.service';

describe('Test taker selection and updates', () => {
  let service: TestTakerSelectionService;
  let closing: Subject<void>;
  const include = jest.fn();
  const exclude = jest.fn();
  const invalidateCache = jest.fn();
  const open = jest.fn();
  const rows = (count: number) => Array.from({ length: count }, (_, index) => ({
    testTaker: 'T', login: String(index), mode: 'M', consider: false
  }));

  beforeEach(() => {
    jest.useFakeTimers();
    closing = new Subject<void>();
    include.mockReset().mockReturnValue(of(true));
    exclude.mockReset().mockReturnValue(of(true));
    invalidateCache.mockClear();
    open.mockClear();
    TestBed.configureTestingModule({
      imports: [GermanTranslationsTestingModule],
      providers: [
        TestTakerSelectionService,
        { provide: MatDialogRef, useValue: { beforeClosed: () => closing } },
        { provide: MatSnackBar, useValue: { open } },
        { provide: TestResultService, useValue: { invalidateCache } },
        { provide: WorkspaceService, useValue: { markTestTakersAsConsidered: include, markTestTakersAsExcluded: exclude } }
      ]
    });
    service = TestBed.inject(TestTakerSelectionService);
  });

  afterEach(() => jest.useRealTimers());

  it('updates both directions once per login, leaving unknown rows untouched', () => {
    const [row] = rows(1);
    service.replace([row, { ...row, mode: 'other' }, { ...row, consider: null }]);
    service.toggleGroup();
    expect(service.selectedCount()).toBe(2);
    service.save(5, 'include');
    expect(include).toHaveBeenCalledWith(5, ['0']);
    expect(service.rows().map(item => item.consider)).toEqual([true, true, null]);
    expect(service.allSelected()).toBe(false);
    service.toggleGroup('other');
    service.save(5, 'exclude');
    expect(exclude).toHaveBeenCalledWith(5, ['0']);
    expect(service.excludedCount()).toBe(2);
    expect(service.selectedCount()).toBe(0);
    expect(invalidateCache).toHaveBeenCalledTimes(2);
  });

  it.each([
    { action: 'include', count: 500 }, { action: 'include', count: 501 },
    { action: 'exclude', count: 500 }, { action: 'exclude', count: 501 }
  ] as const)('sends $count distinct logins for $action in packages of at most 500', ({ action, count }) => {
    const expected = action === 'include';
    const original = rows(count).map(row => ({ ...row, consider: !expected }));
    service.replace(original);
    service.toggleGroup();
    jest.runAllTimers();
    service.save(5, action);
    const update = expected ? include : exclude;
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][1]).toHaveLength(500);
    jest.runAllTimers();
    expect(update).toHaveBeenCalledTimes(count === 500 ? 1 : 2);
    expect(update.mock.calls.flatMap(call => call[1])).toEqual(original.map(row => row.login));
    expect(service.rows().every(row => row.consider === expected)).toBe(true);
    expect(service.busy()).toBe(false);
    expect(service.selectedCount()).toBe(0);
  });

  it.each(['include', 'exclude'] as const)('keeps the last login selected on a failed second %s request', action => {
    const update = action === 'include' ? include : exclude;
    update.mockReturnValueOnce(of(true)).mockReturnValueOnce(of(false));
    service.replace(rows(501).map(row => ({ ...row, consider: action === 'exclude' })));
    service.toggleGroup();
    jest.runAllTimers();
    service.save(5, action);
    jest.runAllTimers();
    expect(service.selectedCount()).toBe(1);
    expect(service.isSelected(service.rows()[500])).toBe(true);
    expect(service.rows()[500].consider).toBe(action === 'exclude');
    expect(invalidateCache).toHaveBeenCalledTimes(1);
  });

  it.each([of(false), throwError(() => new Error('failed')), EMPTY])(
    'keeps unconfirmed selections for retry when an update fails',
    failure => {
      include.mockReturnValueOnce(of(true)).mockReturnValueOnce(failure);
      service.replace(rows(1001));
      service.toggleGroup();
      jest.runAllTimers();
      service.save(5, 'include');
      expect(service.progress()).toBe(50);
      expect(service.selectedCount()).toBe(501);
      expect(include.mock.calls[0][1]).toHaveLength(500);
      jest.runAllTimers();
      expect(include).toHaveBeenCalledTimes(2);
      expect(invalidateCache).toHaveBeenCalledTimes(1);
      expect(service.excludedCount()).toBe(501);
      expect(service.selectedCount()).toBe(501);
      expect(service.busy()).toBe(false);
      expect(open).toHaveBeenCalledTimes(1);
      service.save(5, 'include');
      jest.runAllTimers();
      expect(include.mock.calls[2][1]).toEqual(include.mock.calls[1][1]);
      expect(include).toHaveBeenLastCalledWith(5, ['1000']);
      expect(service.excludedCount()).toBe(0);
      expect(service.selectedCount()).toBe(0);
    }
  );

  it('blocks competing operations and stops scheduling batches on close', () => {
    const result = new Subject<boolean>();
    exclude.mockReturnValueOnce(result);
    service.replace(rows(501));
    service.toggleGroup();
    service.save(5, 'include');
    expect(include).not.toHaveBeenCalled();
    jest.runAllTimers();
    service.save(5, 'exclude');
    service.toggleGroup();
    service.toggle(service.rows()[0]);
    service.save(5, 'include');
    expect(include).not.toHaveBeenCalled();
    expect(service.selectedCount()).toBe(501);
    result.next(true);
    closing.next();
    jest.runAllTimers();
    expect(exclude).toHaveBeenCalledTimes(1);
    expect(service.busy()).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it('restores a pending selection only for matching, selectable rows after revalidation', () => {
    const [retained, unknown, removed] = rows(3);
    service.replace([retained, unknown, removed]);
    service.toggleGroup();
    include.mockReturnValueOnce(of(false));
    service.save(5, 'include');
    const current = { ...retained };
    service.refresh([
      { ...retained, testTaker: 'other-file' }, { ...retained, mode: 'other-mode' },
      { ...unknown, consider: null }, current
    ]);
    expect(service.selectedCount()).toBe(1);
    expect(service.isSelected(current)).toBe(true);
    expect(service.isSelected(retained)).toBe(false);
    service.save(5, 'include');
    expect(include).toHaveBeenLastCalledWith(5, [retained.login]);
  });

  it('cancels selection timers and stale responses when validation data changes', () => {
    service.replace(rows(1201));
    service.toggleGroup('M');
    service.replace(rows(1));
    jest.runAllTimers();
    expect(service.selectedCount()).toBe(0);
    const pending = new Subject<boolean>();
    include.mockReturnValue(pending);
    service.toggleGroup();
    service.save(5, 'include');
    service.replace(rows(1));
    pending.next(true);
    expect(service.excludedCount()).toBe(1);
    expect(service.busy()).toBe(false);
  });
});
