import { Booklet, Unit, UnitResult } from './test-results.models';

export function hasGeogebraResponse(unit: Unit): boolean {
  if (!unit || !unit.results || !Array.isArray(unit.results)) {
    return false;
  }

  return unit.results.some(
    (response: UnitResult) => response.value && response.value.startsWith('UEsD')
  );
}

export function responseStatusColor(status: string): string {
  switch (status) {
    case 'VALUE_CHANGED':
      return 'green';
    case 'NOT_REACHED':
      return 'blue';
    case 'CODING_INCOMPLETE':
      return 'red';
    case 'CODING_COMPLETE':
      return 'violet';
    default:
      return 'lightgrey';
  }
}

export function hasShortBookletProcessingTime(booklet: Booklet, thresholdMs: number): boolean {
  const duration = booklet.shortestRunDurationMs;
  return typeof duration === 'number' && duration < thresholdMs;
}
