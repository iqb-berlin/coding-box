export function logTime(timestamp: string | undefined): number | null {
  const ms = Number(timestamp);
  // JavaScript dates are limited to 100 million days on either side of the epoch.
  return ms > 0 && ms <= 8_640_000_000_000_000 ? ms : null;
}

export function formatLogSpan(from: number | null, to: number | null): string | null {
  if (from === null || to === null || to <= from) return null;

  const totalSeconds = Math.floor((to - from) / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  // Format as MM:SS
  return `${minutes.toString().padStart(2, '0')}:${seconds
    .toString()
    .padStart(2, '0')}`;
}

export function formatLogTimestamp(timestamp: string): string | null {
  const ms = logTime(timestamp);
  if (ms === null) return null;

  return new Date(ms).toLocaleString('de-DE', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

export function filterAndSortLogs<T extends { ts: string; key: string; parameter: string }>(
  logs: readonly T[],
  query = ''
): T[] {
  const searchTerm = query.toLowerCase();
  const matching = searchTerm ? logs.filter(log => log.key.toLowerCase().includes(searchTerm) ||
    log.parameter.toLowerCase().includes(searchTerm)) : [...logs];
  return matching.sort((a, b) => (logTime(b.ts) ?? 0) - (logTime(a.ts) ?? 0));
}
