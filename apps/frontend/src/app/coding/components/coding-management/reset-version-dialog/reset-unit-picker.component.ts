import {
  ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, model, signal
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatChipsModule } from '@angular/material/chips';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { TranslateModule } from '@ngx-translate/core';
import { CodingVersionService } from '../../../services/coding-version.service';

@Component({
  selector: 'coding-box-reset-unit-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatAutocompleteModule, MatChipsModule, MatFormFieldModule, MatIconModule, TranslateModule],
  styles: ['mat-form-field { width: 100%; }'],
  template: `
    <mat-form-field appearance="outline" subscriptSizing="dynamic">
      <mat-label>{{ 'coding-management.reset-dialog.units-label' | translate }}</mat-label>
      <mat-chip-grid #selectedUnits [attr.aria-label]="'ui-text.reset-version-dialog.unit-selection' | translate">
        @for (unit of pickedUnits(); track unit) {
          <mat-chip-row (removed)="removeUnit(unit)">
            {{ unit }}
            <button matChipRemove [attr.aria-label]="'ui-text.reset-version-dialog.remove-unit' | translate: { unit: unit }">
              <mat-icon>cancel</mat-icon>
            </button>
          </mat-chip-row>
        }
      </mat-chip-grid>
      <input [matChipInputFor]="selectedUnits" #unitSearch [matAutocomplete]="units" [value]="unitQuery()"
        (focus)="loadUnits()" (input)="unitQuery.set(unitSearch.value)"
        [placeholder]="'ui-text.reset-version-dialog.search-units' | translate">
      <mat-autocomplete #units="matAutocomplete" (optionSelected)="addUnit($event.option.value); unitSearch.value = ''">
        @for (unit of matchingUnits(); track unit) {
          <mat-option [value]="unit">{{ unit }}</mat-option>
        } @empty {
          <mat-option disabled>{{ unitListMessage() | translate }}</mat-option>
        }
      </mat-autocomplete>
    </mat-form-field>
  `
})
export class ResetUnitPickerComponent {
  readonly workspaceId = input.required<number>();
  readonly unitFilters = input.required<string[]>();
  private readonly backend = inject(CodingVersionService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly units = signal<string[]>([]);
  private readonly unitListState = signal<'idle' | 'loading' | 'ready' | 'error'>('idle');
  readonly pickedUnits = model<string[]>([]);
  protected readonly unitQuery = signal('');
  protected readonly matchingUnits = computed(() => {
    const query = this.unitQuery().trim().toLowerCase();
    const selected = new Set(this.unitFilters());
    return this.units().filter(unit => !selected.has(unit) && unit.toLowerCase().includes(query));
  });

  protected readonly unitListMessage = computed(() => {
    if (this.unitListState() === 'error') return 'ui-text.reset-version-dialog.unit-list-error';
    if (this.unitListState() === 'ready') return 'ui-text.reset-version-dialog.no-matching-units';
    return 'ui-text.reset-version-dialog.loading-units';
  });

  protected loadUnits(): void {
    if (['loading', 'ready'].includes(this.unitListState())) return;
    this.unitListState.set('loading');
    this.backend.getResetUnits(this.workspaceId()).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: units => { this.units.set(units); this.unitListState.set('ready'); },
      error: () => this.unitListState.set('error')
    });
  }

  protected addUnit(unit: string): void {
    this.pickedUnits.update(units => [...new Set([...units, unit])]);
    this.unitQuery.set('');
  }

  protected removeUnit(unit: string): void {
    this.pickedUnits.update(units => units.filter(value => value !== unit));
  }
}
