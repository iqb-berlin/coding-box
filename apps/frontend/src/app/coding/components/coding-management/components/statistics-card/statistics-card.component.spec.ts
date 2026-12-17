import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslateModule } from '@ngx-translate/core';
import { StatisticsCardComponent } from './statistics-card.component';

describe('StatisticsCardComponent', () => {
  let component: StatisticsCardComponent;
  let fixture: ComponentFixture<StatisticsCardComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [
        StatisticsCardComponent,
        TranslateModule.forRoot()
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(StatisticsCardComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should emit loadStatistics when load button is clicked', () => {
    jest.spyOn(component.loadStatistics, 'emit');
    fixture.componentRef.setInput('statisticsLoaded', false);
    fixture.componentRef.setInput('isLoading', false);
    fixture.detectChanges();

    const button: HTMLButtonElement = fixture.nativeElement.querySelector('button.statistics-load-button');
    expect(button.textContent).toContain('coding-management.tooltips.load-statistics');
    button.click();
    expect(component.loadStatistics.emit).toHaveBeenCalled();
  });

  it('should emit versionChange when version is changed', () => {
    jest.spyOn(component.versionChange, 'emit');
    component.onVersionChange('v2');
    expect(component.versionChange.emit).toHaveBeenCalledWith('v2');
  });

  it('should calculate status percentage correctly', () => {
    fixture.componentRef.setInput('codingStatistics', {
      totalResponses: 100,
      statusCounts: { 200: 25, 300: 75 }
    });
    expect(component.getStatusPercentage('200')).toBe(25);
    expect(component.getStatusPercentage('300')).toBe(75);
  });

  it('should return 0 percentage for missing status', () => {
    fixture.componentRef.setInput('codingStatistics', {
      totalResponses: 100,
      statusCounts: { 200: 25 }
    });
    expect(component.getStatusPercentage('999')).toBe(0);
  });

  it('should format difference correctly', () => {
    expect(component.formatDifference(10)).toBe('+10');
    expect(component.formatDifference(-5)).toBe('-5');
    expect(component.formatDifference(0)).toBe('±0');
    expect(component.formatDifference(null)).toBe('');
  });

  it('should calculate total responses difference', () => {
    fixture.componentRef.setInput('selectedVersion', 'v2');
    fixture.componentRef.setInput('codingStatistics', { totalResponses: 150, statusCounts: {} });
    fixture.componentRef.setInput('referenceStatistics', { totalResponses: 100, statusCounts: {} });

    expect(component.getTotalResponsesDifference()).toBe(50);
  });

  it('should use backend-provided coding-relevant totals without UI subtraction', () => {
    fixture.componentRef.setInput('codingStatistics', {
      totalResponses: 10,
      baseResponseCount: 7,
      derivedResponseCount: 3,
      derivedVariableCount: 2,
      statusCounts: { 5: 10 },
      derivedStatusCounts: { 5: 3 }
    });

    expect(component.effectiveTotalResponses).toBe(10);
    expect(component.effectiveDerivedResponses).toBe(3);
    expect(component.derivedAnswerCount).toBe(3);
    expect(component.derivedVariableCount).toBe(2);
    expect(component.hasDerivedStatistics).toBe(true);
  });

  it('should not infer derived answers from derived variable definitions', () => {
    fixture.componentRef.setInput('codingStatistics', {
      totalResponses: 2926,
      baseResponseCount: 2926,
      derivedResponseCount: 0,
      derivedVariableCount: 2,
      statusCounts: {
        5: 1781,
        6: 273,
        7: 7,
        8: 865
      },
      derivedStatusCounts: {}
    });

    expect(component.effectiveTotalResponses).toBe(2926);
    expect(component.derivedAnswerCount).toBe(0);
    expect(component.derivedVariableCount).toBe(2);
    expect(component.hasDerivedStatistics).toBe(false);
  });

  it('should not show derived answers after the run was reset', () => {
    fixture.componentRef.setInput('codingStatistics', {
      totalResponses: 0,
      baseResponseCount: 0,
      derivedResponseCount: 0,
      derivedVariableCount: 2,
      statusCounts: {},
      derivedStatusCounts: {}
    });

    expect(component.effectiveTotalResponses).toBe(0);
    expect(component.derivedAnswerCount).toBe(0);
    expect(component.derivedVariableCount).toBe(2);
    expect(component.hasDerivedStatistics).toBe(false);
    expect(component.showCodingStatisticsEmptyState).toBe(true);
    expect(component.codingStatisticsEmptyTextKey).toBe('coding-management.statistics.no-coding-results-text');
  });

  it('should not subtract raw statuses in the UI for legacy cached statistics', () => {
    fixture.componentRef.setInput('codingStatistics', {
      totalResponses: 4,
      statusCounts: { 1: 2, 2: 2 }
    });

    expect(component.effectiveTotalResponses).toBe(4);
    expect(component.getStatuses()).toEqual([]);
    expect(component.showCodingStatisticsEmptyState).toBe(false);
    expect(component.codingStatisticsEmptyTextKey).toBe('coding-management.statistics.only-raw-statuses-text');
  });

  it('should render derived answer statistics when available', () => {
    fixture.componentRef.setInput('statisticsLoaded', true);
    fixture.componentRef.setInput('isLoading', false);
    fixture.componentRef.setInput('codingStatistics', {
      totalResponses: 10,
      baseResponseCount: 7,
      derivedResponseCount: 3,
      derivedVariableCount: 1,
      statusCounts: { 5: 10 },
      derivedStatusCounts: { 5: 3 }
    });

    fixture.detectChanges();

    const text = fixture.nativeElement.textContent;
    expect(text).toContain('coding-management.statistics.derived-answers');
    expect(text).toContain('3');
  });

  it('should return null for difference when no reference statistics', () => {
    fixture.componentRef.setInput('selectedVersion', 'v2');
    fixture.componentRef.setInput('codingStatistics', { totalResponses: 150, statusCounts: {} });
    fixture.componentRef.setInput('referenceStatistics', null);

    expect(component.getTotalResponsesDifference()).toBeNull();
  });

  it('should emit statusClick when status is clicked', () => {
    jest.spyOn(component.statusClick, 'emit');
    component.onStatusClick('200');
    expect(component.statusClick.emit).toHaveBeenCalledWith('200');
  });

  it('should keep DERIVE_ERROR visible and provide the explanatory tooltip key', () => {
    expect(component.mapStatusToString(4)).toBe('DERIVE_ERROR');
    expect(component.getStatusTooltipKey('4')).toBe('response-status.tooltips.DERIVE_ERROR');
    expect(component.getStatusTooltipKey('DERIVE_ERROR')).toBe('response-status.tooltips.DERIVE_ERROR');
  });

  it('should emit derivedClick when derived answers are clicked', () => {
    jest.spyOn(component.derivedClick, 'emit');
    component.onDerivedClick();
    expect(component.derivedClick.emit).toHaveBeenCalled();
  });
});
