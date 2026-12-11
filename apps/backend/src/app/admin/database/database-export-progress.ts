export type DatabaseExportPhase = 'persons';

export function readDatabaseExportProgress(raw: unknown, status: string) {
  const phase = typeof raw === 'object' && raw !== null && 'phase' in raw && raw.phase === 'persons' ?
    'persons' as const : undefined;
  const percentage = typeof raw === 'object' && raw !== null && 'percentage' in raw ? raw.percentage : raw;
  const fallback = status === 'completed' ? 100 : 0;
  const progress = typeof percentage === 'number' && Number.isFinite(percentage) ?
    Math.max(0, Math.min(100, Math.round(percentage))) : fallback;
  return { progress, ...(phase && status === 'running' ? { phase } : {}) };
}
