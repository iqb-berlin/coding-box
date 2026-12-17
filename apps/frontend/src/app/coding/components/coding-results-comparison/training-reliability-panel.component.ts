import { DecimalPipe, PercentPipe } from '@angular/common';
import {
  ChangeDetectionStrategy, Component, inject, input, model, output
} from '@angular/core';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatButtonModule } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslateModule } from '@ngx-translate/core';
import { variableKey } from '../../utils/variable-key.util';
import { TrainingReliabilityFacade } from './training-reliability.facade';
import { VariableKappaSummary } from './training-reliability';
import { activateOnKeyboard } from '../../../shared/utils/keyboard-activation.util';
import type {
  TrainingKappaVariableDto as KappaVariable
} from '../../../../../../../api-dto/coding/training-kappa-statistics.dto';

@Component({
  selector: 'coding-box-training-reliability-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DecimalPipe, PercentPipe, MatButtonModule, MatIcon, MatProgressSpinner,
    MatSlideToggleModule, MatTooltipModule, TranslateModule
  ],
  templateUrl: './training-reliability-panel.component.html',
  styleUrl: './training-reliability-panel.component.scss'
})
export class TrainingReliabilityPanelComponent {
  private readonly reliability = inject(TrainingReliabilityFacade);
  protected readonly variableKey = variableKey;
  protected readonly onActionKeydown = activateOnKeyboard;
  readonly coderCount = input.required<number>();
  readonly expanded = model.required<boolean>();
  readonly loadRequested = output<void>();
  readonly optionsChanged = output<void>();
  readonly exportRequested = output<void>();

  protected readonly isLoadingKappa = this.reliability.isLoading;
  protected readonly kappaStatistics = this.reliability.statistics;
  protected readonly useWeightedMean = this.reliability.useWeightedMean;
  protected readonly useCodeLevel = this.reliability.useCodeLevel; // true = code level, false = score level
  protected readonly isExportingReliability = this.reliability.isExporting;
  protected readonly variableKappaSummaries = this.reliability.variableKappaSummaries;

  protected toggleKappaStatistics(): void {
    this.expanded.update(value => !value);
    if (this.expanded() && !this.kappaStatistics()) {
      this.loadRequested.emit();
    }
  }

  protected setWeightingMethod(weighted: boolean): void {
    this.reliability.setWeightingMethod(weighted);
    this.optionsChanged.emit();
  }

  protected setCalculationLevel(codeLevel: boolean): void {
    this.reliability.setCalculationLevel(codeLevel);
    this.optionsChanged.emit();
  }

  protected hasKappaNoDoubleCodingState(): boolean {
    return this.kappaStatistics()?.workspaceSummary.totalDoubleCodedResponses === 0;
  }

  private buildVariableSummaryKey(unitName: string, variableId: string): string {
    return `${unitName}::${variableId}`;
  }

  protected getVariableSummary(variable: Pick<KappaVariable, 'unitName' | 'variableId'>): VariableKappaSummary | undefined {
    const key = this.buildVariableSummaryKey(variable.unitName, variable.variableId);
    return this.variableKappaSummaries().find(summary => summary.key === key);
  }

  protected getVariableLabel(variable: Pick<KappaVariable, 'unitName' | 'variableId'>): string {
    return `${variable.unitName} - ${variable.variableId}`;
  }

  protected getKappaCellClass(kappa: number | null): string {
    if (kappa === null) {
      return 'kappa-na';
    }
    if (kappa < 0.4) {
      return 'kappa-low';
    }
    if (kappa < 0.6) {
      return 'kappa-fair';
    }
    if (kappa < 0.81) {
      return 'kappa-moderate';
    }
    if (kappa <= 0.95) {
      return 'kappa-good';
    }
    return 'kappa-perfect';
  }
}
