export type DatabaseExportPhase = 'counting' | 'persons';

export function readDatabaseExportProgress(raw: unknown, status: string): { progress: number; phase?: DatabaseExportPhase } {
  const phase = typeof raw === 'object' && raw !== null && 'phase' in raw ? raw.phase : undefined;
  const percentage = typeof raw === 'object' && raw !== null && 'percentage' in raw ? raw.percentage : raw;
  const fallback = status === 'completed' ? 100 : 0;
  const progress = typeof percentage === 'number' && Number.isFinite(percentage) ?
    Math.max(0, Math.min(100, Math.round(percentage))) : fallback;
  return { progress, ...(status === 'running' && (phase === 'counting' || phase === 'persons') ? { phase } : {}) };
}
