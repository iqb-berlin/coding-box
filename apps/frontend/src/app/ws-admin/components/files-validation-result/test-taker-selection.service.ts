import { SelectionModel } from '@angular/cdk/collections';
import {
  computed, DestroyRef, inject, Injectable, signal
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import {
  concatMap, finalize, first, from, map, of, Subject, Subscription, switchMap, takeUntil, timer
} from 'rxjs';
import { TestResultService } from '../../../shared/services/test-result/test-result.service';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import { WorkspaceService } from '../../../workspace/services/workspace.service';
import { FilteredTestTaker } from './files-validation-view-model';

const UPDATE_BATCH_SIZE = 500;

@Injectable()
export class TestTakerSelectionService {
  private readonly workspace = inject(WorkspaceService);
  private readonly results = inject(TestResultService);
  private readonly snackBar = inject(MatSnackBar);
  private readonly translate = injectUiTranslator();
  private readonly destroyRef = inject(DestroyRef);
  private readonly reset = new Subject<void>();
  private readonly closing = inject(MatDialogRef).beforeClosed();
  private selectionClosing?: Subscription;
  private pendingTimer?: ReturnType<typeof setTimeout>;
  private readonly selecting = signal(false);
  private readonly selection = new SelectionModel<FilteredTestTaker>(true);
  private readonly changes = toSignal(this.selection.changed, { initialValue: null });
  private readonly items = signal<FilteredTestTaker[]>([]);
  private readonly known = computed(() => this.items().filter(item => this.isKnown(item)));

  readonly rows = this.items.asReadonly();
  readonly excludedCount = computed(() => this.items().filter(row => row.consider === false).length);
  readonly selectedCount = computed(() => {
    this.changes();
    return this.selection.selected.length;
  });

  readonly allSelected = computed(() => this.selectedCount() > 0 && this.selectedCount() === this.known().length);
  readonly saving = signal<'include' | 'exclude' | null>(null);
  readonly progress = signal(0);
  readonly busy = computed(() => this.selecting() || !!this.saving());

  private readonly groups = computed(() => {
    const groups = new Map<string, FilteredTestTaker[]>();
    for (const item of this.known()) {
      const group = groups.get(item.mode) ?? [];
      group.push(item);
      groups.set(item.mode, group);
    }
    return groups;
  });

  readonly modes = computed(() => {
    this.changes();
    return Array.from(this.groups(), ([mode, rows]) => ({
      mode, count: rows.length, selected: rows.every(row => this.selection.isSelected(row))
    }));
  });

  constructor() {
    this.destroyRef.onDestroy(() => this.cancel());
  }

  private cancel(): void {
    this.selectionClosing?.unsubscribe();
    clearTimeout(this.pendingTimer);
    this.selecting.set(false);
    this.reset.next();
  }

  replace(rows: FilteredTestTaker[]): void {
    this.cancel();
    this.selection.clear();
    this.items.set(rows);
  }

  refresh(rows: FilteredTestTaker[]): void {
    // Revalidation returns new objects. Keep unconfirmed selections for retry
    // only when the same file, login and mode are still selectable.
    const key = (row: FilteredTestTaker) => JSON.stringify([row.testTaker, row.login, row.mode]);
    const selected = new Set(this.selection.selected.map(key));
    this.replace(rows);
    if (!selected.size) return;
    for (const row of this.known()) {
      if (selected.has(key(row))) this.selection.select(row);
    }
  }

  isKnown(row: FilteredTestTaker): boolean {
    return typeof row.consider === 'boolean';
  }

  isSelected(row: FilteredTestTaker): boolean {
    this.changes();
    return this.selection.isSelected(row);
  }

  toggle(row: FilteredTestTaker): void {
    if (!this.busy() && this.isKnown(row)) this.selection.toggle(row);
  }

  toggleGroup(mode?: string): void {
    if (this.busy()) return;
    const rows = mode === undefined ? this.known() : this.groups().get(mode);
    if (!rows?.length) return;
    const remove = rows.every(row => this.selection.isSelected(row));
    const size = mode === undefined ? 500 : 200;
    this.selecting.set(true);
    this.selectionClosing = this.closing.subscribe(() => this.cancel());
    const processBatch = (start: number) => {
      const batch = rows.slice(start, start + size);
      if (remove) this.selection.deselect(...batch);
      else this.selection.select(...batch);
      if (start + size < rows.length) {
        this.pendingTimer = setTimeout(() => processBatch(start + size), 0);
      } else {
        this.selectionClosing?.unsubscribe();
        this.selecting.set(false);
      }
    };
    processBatch(0);
  }

  save(workspaceId: number | undefined, action: 'include' | 'exclude'): void {
    if (!workspaceId || this.busy() || !this.selectedCount()) return;
    const selected = new Map<string, FilteredTestTaker[]>();
    for (const row of this.selection.selected) {
      const group = selected.get(row.login) ?? [];
      group.push(row);
      selected.set(row.login, group);
    }
    const logins = [...selected.keys()];
    const batches: string[][] = [];
    for (let i = 0; i < logins.length; i += UPDATE_BATCH_SIZE) {
      batches.push(logins.slice(i, i + UPDATE_BATCH_SIZE));
    }

    this.saving.set(action);
    const include = action === 'include';
    let saved = 0;
    from(batches).pipe(
      concatMap((batch, index) => (index ? timer(100) : of(0)).pipe(
        switchMap(() => (include ?
          this.workspace.markTestTakersAsConsidered(workspaceId, batch) :
          this.workspace.markTestTakersAsExcluded(workspaceId, batch))),
        first(),
        map(success => {
          if (!success) throw new Error('Test taker update failed');
          return batch;
        })
      )),
      takeUntil(this.closing),
      takeUntil(this.reset),
      takeUntilDestroyed(this.destroyRef),
      finalize(() => {
        this.saving.set(null);
        this.progress.set(0);
      })
    ).subscribe({
      next: batch => {
        const done = new Set(batch);
        // SelectionModel tracks object identity. Remove confirmed rows before replacing them.
        for (const login of batch) this.selection.deselect(...(selected.get(login) ?? []));
        this.items.update(rows => rows.map(row => (this.isKnown(row) && done.has(row.login) ?
          { ...row, consider: include } : row)));
        this.results.invalidateCache(workspaceId);
        saved += batch.length;
        this.progress.set(Math.round((100 * saved) / logins.length));
      },
      error: () => this.snackBar.open(this.translate('ui-text.files-validation.update-failed'), 'OK', { duration: 6000 })
    });
  }
}
