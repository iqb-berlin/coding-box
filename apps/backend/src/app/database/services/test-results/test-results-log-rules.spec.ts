import type { BookletLog } from '../../entities/bookletLog.entity';
import type { Unit } from '../../entities/unit.entity';
import type { UnitLog } from '../../entities/unitLog.entity';
import { evaluateLogStates, expandLogFilters, matchesLogFilters } from './test-results-log-rules';
import { findLoadingAnomaly } from './test-results-log-timing';

const event = (key: string, parameter: string, ts: number, id = ts) => ({
  key, parameter, ts, id, bookletid: 1
} as BookletLog);
const controller = (value: string, ts: number) => event('CONTROLLER', value, ts);
const unitEvent = (key: string, parameter: string, ts: number) => ({
  key, parameter, ts, id: ts, unitid: 1
} as UnitLog);
const loading = unitEvent('PLAYER', 'LOADING', 10);
const rules = (logs: BookletLog[], unitLogs: UnitLog[] = []) => evaluateLogStates(
  logs, unitLogs.length ? [{ id: 1, alias: 'A' } as Unit] : [], new Map([[1, unitLogs]]), 3
);
const codes = (logs: BookletLog[], units: UnitLog[] = []) => rules(logs, units).map(item => item.code);

describe('technical test diagnostics', () => {
  it('distinguishes a restart after termination, an earlier error and a final error', () => {
    const history = [controller('RUNNING', 1), controller('ERROR', 2), controller('TERMINATED', 3)];
    expect(codes(history)).toEqual(['controller_error_earlier']);
    expect(codes([...history, controller('LOADING', 4)])).toContain('missing_termination');
    expect(codes([...history, controller('ERROR', 4)])).toEqual(['controller_error']);
    expect(codes([...history, event('CONTROLLER', 'RUNNING', 3, 5)])).toContain('missing_termination');
    expect(codes([...history, controller('TERMINATED_PAUSED', 4)])).not.toContain('missing_termination');
  });

  it('only flags an unresolved final player load', () => {
    const start = [controller('RUNNING', 1)];
    expect(codes(start, [loading])).toContain('player_stuck_loading');
    expect(codes(start, [loading, loading, unitEvent('PLAYER', 'RUNNING', 11)])).not.toContain('player_stuck_loading');
    expect(codes(start, [loading, unitEvent('PRESENTATION_PROGRESS', 'some', 11)])).not.toContain('player_stuck_loading');
    expect(codes([...start, event('CURRENT_UNIT_ID', 'B', 11)], [loading])).not.toContain('player_stuck_loading');
    expect(codes([...start, controller('TERMINATED', 11)], [loading])).not.toContain('player_stuck_loading');
  });

  it('separates missing reports from incomplete presentation and response', () => {
    const logs = [controller('RUNNING', 1), event('CURRENT_UNIT_ID', ' A ', 2)];
    const states = [unitEvent('PRESENTATION_PROGRESS', 'some', 3), unitEvent('RESPONSE_PROGRESS', 'some', 4)];
    expect(codes(logs, states)).toEqual(['missing_termination', 'presentation_incomplete', 'response_incomplete']);
    expect(codes(logs, [states[0]])).toContain('progress_missing');
    expect(codes(logs, [...states, unitEvent('RESPONSE_PROGRESS', 'complete', 5)])).not.toContain('response_incomplete');
  });

  it('ignores synthetic connection times and shows one timer hint for the final state', () => {
    const logs = [
      controller('RUNNING', 1), event('CONNECTION', 'LOST', 0), event('CONNECTION', 'POLLING', 0),
      event('TESTLETS_TIMELEFT', '{"a":0,"b":0.5}', 4), controller('TERMINATED', 5)
    ];
    expect(codes(logs)).toEqual(['timer_left_on_exit', 'connection_lost']);
    expect(codes([...logs, event('TESTLETS_TIMELEFT', '{"b":0}', 6)])).toEqual(['connection_lost']);
    expect(codes([...logs, event('FOCUS', 'HAS', 0)])).toContain('timestamp_zero');
    expect(matchesLogFilters(rules(logs), expandLogFilters(['review']))).toBe(false);
    expect(matchesLogFilters(rules(logs), expandLogFilters(['timer_never_finished']))).toBe(true);
  });

  it('keeps three starts and high load times as context', () => {
    const starts = [1, 2, 3].map(ts => controller('LOADING', ts));
    expect(codes(starts.slice(0, 2))).not.toContain('repeated_start');
    expect(codes(starts)).toContain('repeated_start');
    const load = (ms: number) => findLoadingAnomaly(
      [{
        id: 1, bookletid: 1, loadcompletems: ms, ts: 1, browser: '', os: '', screen: ''
      }], [], new Map(), {
        longLoadingThresholdMs: 30000, repeatedStartThreshold: 3, sessionSpanThresholdMs: 86400000, focusLostThresholdMs: 300000
      }
    );
    expect(load(29999)).toBeUndefined();
    expect(load(30000)).toMatchObject({ code: 'long_loading', severity: 'info' });
    expect(load(60000)).toMatchObject({ code: 'very_long_loading', severity: 'info' });
  });
});
