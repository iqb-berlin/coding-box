// An undated entry and all entries at the latest timestamp can each be last.
export function possibleLastValues(events: { ts: number; parameter: string }[]): string[] {
  const latest = events.reduce((max, event) => Math.max(max, Number(event.ts) || 0), 0);
  return events.filter(event => !(Number(event.ts) > 0) || Number(event.ts) === latest)
    .map(event => String(event.parameter ?? ''));
}

// Keep only the latest dated candidates and any undated evidence across database pages.
type Progress = 'complete' | 'partial' | 'unclear';

export interface ProgressState {
  ts: number;
  dated?: Progress;
  undated?: Progress;
}

function combine(left?: Progress, right?: Progress): Progress | undefined {
  if (left && right && left !== right) return 'unclear';
  return left ?? right;
}

export function progressStatus(state?: ProgressState): Progress | undefined {
  return combine(state?.dated, state?.undated);
}

export function recordProgress(state: ProgressState | undefined, ts: number, parameter: string): ProgressState {
  const value = state ?? { ts: 0 };
  let report: Progress = 'unclear';
  if (parameter === 'some' || parameter === 'none') report = 'partial';
  if (parameter === 'complete') report = 'complete';
  if (!(ts > 0)) value.undated = combine(value.undated, report);
  else if (ts >= value.ts) {
    value.dated = ts === value.ts ? combine(value.dated, report) : report;
    value.ts = ts;
  }
  return value;
}
