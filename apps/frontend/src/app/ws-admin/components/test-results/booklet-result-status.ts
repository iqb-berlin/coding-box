import {
  Booklet, BookletLog, Unit, UnitResult
} from './test-results.models';

export function calculateBookletProcessingTime(booklet: Booklet): number | null {
  if (
    !booklet.logs ||
      !Array.isArray(booklet.logs) ||
      booklet.logs.length === 0
  ) {
    return null;
  }

  const pollingLog = booklet.logs.find(
    (log: BookletLog) => log.key === 'CONTROLLER' && log.parameter === 'RUNNING'
  );
  const terminatedLog = booklet.logs.find(
    (log: BookletLog) => log.key === 'CONTROLLER' && log.parameter === 'TERMINATED'
  );
  if (pollingLog && terminatedLog) {
    const pollingTime = Number(pollingLog.ts);
    const terminatedTime = Number(terminatedLog.ts);

    if (!Number.isNaN(pollingTime) && !Number.isNaN(terminatedTime)) {
      return terminatedTime - pollingTime;
    }
  }

  return null;
}

export function isBookletComplete(booklet: Booklet): boolean {
  if (
    !booklet.logs ||
      !Array.isArray(booklet.logs) ||
      booklet.logs.length === 0
  ) {
    return true;
  }

  return hasCompleteUnitProgress(booklet.units, booklet.logs);
}

export function hasCompleteUnitProgress(
  units: ReadonlyArray<Pick<Unit, 'alias'>> | undefined, logs: ReadonlyArray<Pick<BookletLog, 'key' | 'parameter'>>
): boolean {
  if (!Array.isArray(units)) return false;
  const visited = new Set(logs.filter(log => log.key === 'CURRENT_UNIT_ID').map(log => log.parameter?.trim()));
  const aliases = units.map(unit => unit.alias?.trim() || '').filter(Boolean);
  return aliases.length > 0 && aliases.every(alias => visited.has(alias));
}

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
  if (
    !booklet.logs ||
      !Array.isArray(booklet.logs) ||
      booklet.logs.length === 0
  ) {
    return false;
  }

  const processingTime = calculateBookletProcessingTime(booklet);
  return (
    processingTime === null ||
      processingTime < thresholdMs
  );
}
