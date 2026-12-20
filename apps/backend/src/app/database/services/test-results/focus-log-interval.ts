import type { BookletLog } from '../../entities/bookletLog.entity';

const boundaries = ['LOADING', 'ERROR', 'TERMINATED', 'TERMINATED_PAUSED'];

function focusEvents(logs: BookletLog[], sessions: { ts: number | null }[]) {
  const events = new Map<number, Set<string>>();
  const add = (time: number, signal: string) => {
    const signals = events.get(time) || new Set<string>();
    signals.add(signal);
    events.set(time, signals);
  };
  let undatedReturnOrBoundary = false;
  for (const log of logs) {
    const boundary = log.key === 'CONTROLLER' && boundaries.includes(log.parameter);
    if (!boundary && !(log.key === 'FOCUS' && ['HAS', 'HAS_NOT'].includes(log.parameter))) continue;
    const time = Number(log.ts);
    if (time > 0) add(time, boundary ? 'boundary' : log.parameter);
    else if (boundary || log.parameter === 'HAS') undatedReturnOrBoundary = true;
  }
  for (const session of sessions) {
    if (Number(session.ts) > 0) add(Number(session.ts), 'boundary');
  }
  return { events: [...events].sort(([a], [b]) => a - b), undatedReturnOrBoundary };
}

// Keep confirmed and uncertain intervals independently. A longer completed
// absence must not obscure a second, still open interval in the same booklet.
export function focusIntervals(logs: BookletLog[], sessions: { ts: number | null }[], lastTimestamp: number) {
  const { events, undatedReturnOrBoundary } = focusEvents(logs, sessions);
  let lostAt = 0;
  let sameRunStart = 0;
  let confirmed = 0;
  let uncertain = { duration: 0, open: false, crossesRun: false };
  let crossed = false;
  const recordUncertain = (end: number, open: boolean) => {
    if (lostAt && end - lostAt > uncertain.duration) {
      uncertain = { duration: end - lostAt, open, crossesRun: crossed };
    }
  };
  for (const [time, signals] of events) {
    const boundary = signals.has('boundary');
    if (boundary) {
      sameRunStart = 0;
      crossed = true;
    }
    if (signals.has('HAS')) {
      // Opposing signals at the same instant cannot establish a definite return.
      const ambiguous = signals.has('HAS_NOT') || undatedReturnOrBoundary;
      if (ambiguous || crossed) recordUncertain(time, false);
      if (sameRunStart && !ambiguous) confirmed = Math.max(confirmed, time - sameRunStart);
      sameRunStart = 0;
      lostAt = 0;
    } else if (signals.has('HAS_NOT')) {
      if (!lostAt) crossed = boundary;
      lostAt ||= time;
      if (!boundary) sameRunStart ||= time;
    }
  }
  recordUncertain(lastTimestamp, true);
  return { confirmed, uncertain };
}
