import {
  ChangeDetectionStrategy, Component, computed, input
} from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { ReactiveFormsModule } from '@angular/forms';
import { startWith, switchMap } from 'rxjs';
import { TranslateModule } from '@ngx-translate/core';
import { MatIcon } from '@angular/material/icon';
import { MatDivider } from '@angular/material/divider';
import { MatCheckbox } from '@angular/material/checkbox';
import { MatFormField, MatHint, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatSelect, MatOption } from '@angular/material/select';
import { MatRadioModule } from '@angular/material/radio';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import { CoderTraining, CaseSelectionMode } from '../../models/coder-training.model';
import { getDuplicateTrainingLabelMatches } from '../../utils/coder-training-display';
import { CoderTrainingForm } from './coder-training-form';

@Component({
  selector: 'coding-box-training-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule, TranslateModule, MatIcon, MatDivider, MatCheckbox,
    MatFormField, MatHint, MatLabel, MatInput, MatSelect, MatOption, MatRadioModule
  ],
  templateUrl: './training-settings.component.html',
  styleUrl: './training-settings.component.scss'
})
export class TrainingSettingsComponent {
  private readonly uiTranslate = injectUiTranslator();
  readonly form = input.required<CoderTrainingForm>();
  readonly trainings = input.required<CoderTraining[]>();
  readonly editingId = input<number>();

  private readonly form$ = toObservable(this.form);
  private readonly label = toSignal(this.form$.pipe(
    switchMap(({ controls }) => controls.trainingLabel.valueChanges.pipe(startWith(controls.trainingLabel.value)))
  ), { initialValue: '' });

  protected readonly mode = toSignal(this.form$.pipe(
    switchMap(({ controls }) => controls.caseSelectionMode.valueChanges.pipe(startWith(controls.caseSelectionMode.value)))
  ));

  protected readonly duplicateLabelWarning = computed(() => {
    const matches = getDuplicateTrainingLabelMatches(this.trainings(), this.label(), this.editingId());
    if (matches.length === 0) {
      return '';
    }

    const ids = matches.slice(0, 3).map(training => `ID ${training.id}`).join(', ');
    const suffix = matches.length > 3 ? this.uiTranslate('ui-text.coder-training.more-trainings', { value1: matches.length - 3 }) : '';
    return this.uiTranslate('ui-text.coder-training.duplicate-label-warning', { ids, suffix });
  });

  readonly modeLabel = computed(() => this.getCaseSelectionModeLabel(this.mode()));

  private getCaseSelectionModeLabel(mode?: CaseSelectionMode | null): string {
    switch (mode || 'oldest_first') {
      case 'oldest_first':
        return this.uiTranslate('ui-text.coder-training.oldest-first');
      case 'newest_first':
        return this.uiTranslate('ui-text.coder-training.newest-first');
      case 'random':
        return this.uiTranslate('ui-text.coder-training.random-cases');
      case 'random_per_testgroup':
        return this.uiTranslate('ui-text.coder-training.random-per-group');
      case 'random_testgroups':
        return this.uiTranslate('ui-text.coder-training.random-groups');
      default:
        return this.uiTranslate('ui-text.coder-training.oldest-first');
    }
  }

  protected getCaseSelectionModeDescription(mode?: CaseSelectionMode | null): string {
    switch (mode || 'oldest_first') {
      case 'oldest_first':
        return this.uiTranslate('ui-text.coder-training.oldest-first-description');
      case 'newest_first':
        return this.uiTranslate('ui-text.coder-training.newest-first-description');
      case 'random':
        return this.uiTranslate('ui-text.coder-training.random-cases-description');
      case 'random_per_testgroup':
        return this.uiTranslate('ui-text.coder-training.random-per-group-description');
      case 'random_testgroups':
        return this.uiTranslate('ui-text.coder-training.random-groups-description');
      default:
        return this.uiTranslate('ui-text.coder-training.oldest-first-description');
    }
  }
}
