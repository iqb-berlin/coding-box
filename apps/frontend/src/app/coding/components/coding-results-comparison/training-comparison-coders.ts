import { FormControl } from '@angular/forms';
import type {
  TrainingComparisonCoderDto,
  WithinTrainingComparisonCoderDto
} from '../../../../../../../api-dto/coding/training-comparison.dto';

function coderKey(coder: TrainingComparisonCoderDto): string {
  return `${coder.trainingId}_${coder.coderId}`;
}

/** One source of truth for page requests, table columns and the two selection controls.
 * null requests the initial default. An empty array is an explicit deselection.
 */
export class TrainingComparisonCoders {
  readonly between = new FormControl<string[] | null>(null);
  readonly within = new FormControl<number[] | null>(null);
  betweenOptions: TrainingComparisonCoderDto[] = [];
  withinOptions: WithinTrainingComparisonCoderDto[] = [];

  reset(): void {
    this.betweenOptions = [];
    this.withinOptions = [];
    this.between.reset();
    this.within.reset();
  }

  acceptBetween(options: TrainingComparisonCoderDto[]): void {
    const current = this.between.value;
    const available = options.map(coderKey);
    this.betweenOptions = options;
    if (current === null) {
      this.between.setValue(available);
      return;
    }
    const selected = new Set(current);
    this.between.setValue(available.filter(key => selected.has(key)));
  }

  acceptWithin(options: WithinTrainingComparisonCoderDto[]): void {
    const available = new Set(options.map(coder => coder.jobId));
    this.withinOptions = options;
    this.within.setValue(this.within.value?.filter(id => available.has(id)) ?? [...available]);
  }

  query(mode: 'between-trainings' | 'within-training') {
    return mode === 'between-trainings' ?
      { selectedCoderKeys: this.between.value ?? undefined } :
      { selectedJobIds: this.within.value ?? undefined };
  }

  columns(mode: 'between-trainings' | 'within-training', hasWithinRows: boolean) {
    const base = ['index', 'unitVariable', 'personInfo', 'replay', 'givenAnswer', 'match'];
    if (mode === 'within-training') {
      const dynamic = hasWithinRows ? (this.within.value ?? []).map(id => `coder_${id}`) : [];
      return { dynamic, displayed: [...base, 'modalValue', ...dynamic, 'discussion'] };
    }
    const selected = new Set(this.between.value);
    const dynamic = this.betweenOptions.map(coderKey).filter(key => selected.has(key)).map(key => `coder_${key}`);
    return { dynamic, displayed: [...base, ...dynamic] };
  }
}
