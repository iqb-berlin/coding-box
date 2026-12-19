import {
  ChangeDetectionStrategy, Component, computed, input, output
} from '@angular/core';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { FormsModule } from '@angular/forms';

@Component({
  selector: 'coding-box-autocomplete-filter',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, MatFormFieldModule, MatInputModule, MatAutocompleteModule],
  template: `
    <mat-form-field appearance="outline" subscriptSizing="dynamic">
      <mat-label>{{ label() }}</mat-label>
      <input matInput [ngModel]="value()" (ngModelChange)="valueChange.emit($event)"
        [errorStateMatcher]="matcher" [matAutocomplete]="choices" />
      @if (errorText()) {
        <mat-error class="regex-filter-error">{{ errorText() }}</mat-error>
      }
    </mat-form-field>
    <mat-autocomplete #choices="matAutocomplete" (optionSelected)="selected.emit()">
      @for (option of suggestions(); track option.id) {
        <mat-option [value]="option.value">{{ option.value }}</mat-option>
      }
    </mat-autocomplete>
  `,
  styles: [`
    :host { display: block; min-width: 0; }
    mat-form-field { width: 100%; }
  `]
})
export class AutocompleteFilterComponent {
  readonly label = input.required<string>();
  readonly value = input.required<string>();
  readonly options = input.required<readonly string[]>();
  readonly errorText = input('');
  readonly valueChange = output<string>();
  readonly selected = output<void>();

  // Filtering moves options. Only count equal values so Material keeps the selected option.
  protected readonly suggestions = computed(() => {
    const seen = new Map<string, number>();
    return this.options().map(value => {
      const occurrence = seen.get(value) ?? 0;
      seen.set(value, occurrence + 1);
      return { value, id: `${value}@@${occurrence}` };
    });
  });

  protected readonly matcher = { isErrorState: () => Boolean(this.errorText()) };
}
