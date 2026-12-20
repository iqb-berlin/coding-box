import type { BookletLog } from '../../entities/bookletLog.entity';
import type { Unit } from '../../entities/unit.entity';
import type { UnitLog } from '../../entities/unitLog.entity';
import {
  collectUnitStates, evaluateLogStates, expandLogFilters, matchesLogFilters
} from './test-results-log-rules';
import { findLoadingAnomalies, findSessionTimingAnomalies } from './test-results-log-timing';

const event = (key: string, parameter: string, ts: number, id = ts) => ({
  key, parameter, ts, id, bookletid: 1
} as BookletLog);
const controller = (value: string, ts: number) => event('CONTROLLER', value, ts);
const unitEvent = (key: string, parameter: string, ts: number) => ({
  key, parameter, ts, id: ts, unitid: 1
} as UnitLog);
const loading = unitEvent('PLAYER', 'LOADING', 10);
const rules = (logs: BookletLog[], unitLogs: UnitLog[] = []) => evaluateLogStates(
  logs, unitLogs.length ? [{ id: 1, alias: 'A' } as Unit] : [], collectUnitStates(unitLogs), 3
);
const codes = (logs: BookletLog[], units: UnitLog[] = []) => rules(logs, units).map(item => item.code);

describe('technical test diagnostics', () => {
  it('distinguishes a restart after termination, an earlier error and a final error', () => {
    const history = [controller('RUNNING', 1), controller('ERROR', 2), controller('TERMINATED', 3)];
    expect(codes(history)).toEqual(['controller_error_earlier']);
    expect(codes([...history, controller('LOADING', 4)])).toContain('missing_termination');
    expect(codes([...history, controller('ERROR', 4)])).toEqual(['controller_error']);
    expect(codes([...history, event('CONTROLLER', 'RUNNING', 3, 5)])).toContain('termination_order_unknown');
    expect(codes([...history, controller('TERMINATED_PAUSED', 4)])).not.toContain('missing_termination');
  });

  it('counts errors before the first navigation and keeps ties independent of the import order', () => {
    const errors = [controller('ERROR', 1), controller('ERROR', 2)];
    const end = controller('TERMINATED', 2);
    const review = expandLogFilters(['review']);
    expect(rules(errors)[0]).toMatchObject({ code: 'controller_error', count: 2, severity: 'critical' });
    for (const events of [[...errors, end], [errors[0], end, errors[1]], [...errors, controller('PAUSED', 0)]]) {
      const results = rules(events);
      expect(results[0]).toMatchObject({ code: 'controller_error_unclear', count: 2, severity: 'info' });
      expect(matchesLogFilters(results, review)).toBe(false);
      expect(matchesLogFilters(results, expandLogFilters(['controller_errors']))).toBe(true);
    }
    const closed = rules([...errors, controller('TERMINATED', 3)]);
    expect(closed[0]).toMatchObject({ code: 'controller_error_earlier', count: 2, severity: 'info' });
    expect(matchesLogFilters(closed, review)).toBe(false);
  });

  it('uses the occurrence for player matching and never invents an order for simultaneous visits', () => {
    const units = [{ id: 1, name: 'A', alias: 'ORIGINAL' }] as Unit[];
    const check = (visits: string[]) => evaluateLogStates(
      [controller('RUNNING', 1), ...visits.map(name => event('CURRENT_UNIT_ID', name, 10))],
      units,
      collectUnitStates([loading]),
      3
    ).map(item => item.code);
    expect(check(['A'])).toContain('player_stuck_loading');
    expect(check(['ORIGINAL'])).toContain('navigation_not_recorded');
    for (const visits of [['A', 'B'], ['B', 'A']]) {
      expect(check(visits)).toContain('player_run_unclear');
      expect(check(visits)).not.toContain('player_stuck_loading');
    }
  });

  it('retains the absent end as context after an error or a pause without adding an open run', () => {
    const start = controller('RUNNING', 1);
    const paused = rules([start, controller('PAUSED', 2)]);
    expect(paused).toEqual([expect.objectContaining({ code: 'end_not_recorded', severity: 'info' })]);
    expect(matchesLogFilters(paused, expandLogFilters(['review']))).toBe(false);
    const error = rules([start, controller('ERROR', 2), controller('ERROR', 3)]);
    expect(error.map(item => item.code)).toEqual(['controller_error', 'end_not_recorded']);
    expect(error[0].count).toBe(2);
    expect(matchesLogFilters(error, expandLogFilters(['review']))).toBe(true);
    expect(matchesLogFilters(error, expandLogFilters(['warning']))).toBe(false);
  });

  it('only flags an unresolved final player load', () => {
    const start = [controller('RUNNING', 1)];
    expect(codes(start, [loading])).toContain('player_stuck_loading');
    expect(codes(start, [loading, loading, unitEvent('PLAYER', 'RUNNING', 11)])).not.toContain('player_stuck_loading');
    expect(codes(start, [loading, unitEvent('PRESENTATION_PROGRESS', 'some', 11)])).not.toContain('player_stuck_loading');
    expect(codes([...start, event('CURRENT_UNIT_ID', 'B', 11)], [loading])).not.toContain('player_stuck_loading');
    expect(codes([...start, controller('TERMINATED', 11)], [loading])).not.toContain('player_stuck_loading');
  });

  it('keeps a simultaneous matching visit but separates ambiguous loads from open errors', () => {
    const start = controller('RUNNING', 1);
    expect(codes([start, event('CURRENT_UNIT_ID', 'A', 10)], [loading])).toContain('player_stuck_loading');
    expect(codes([start, event('CURRENT_UNIT_ID', 'B', 10)], [loading])).toContain('player_run_unclear');
    expect(codes([start, controller('TERMINATED', 10)], [loading])).toContain('player_run_unclear');
    expect(codes([start, controller('TERMINATED', 9), controller('ERROR', 11)], [loading]))
      .toEqual(expect.arrayContaining(['controller_error', 'player_run_unclear']));
    expect(codes([], [loading])).toContain('player_run_unclear');
    expect(codes([], [])).toEqual(['booklet_logs_missing']);
    expect(codes([start], [unitEvent('PLAYER', 'LOADING', 0)])).not.toContain('player_stuck_loading');
  });

  it('marks a new session without a matching visit or a tied player state as ambiguous', () => {
    const logs = [controller('RUNNING', 1)];
    const states = collectUnitStates([loading]);
    const units = [{ id: 1, alias: 'A' }] as Unit[];
    const result = () => evaluateLogStates(logs, units, states, 3, [{ ts: 5 }]).map(item => item.code);
    expect(result()).toContain('player_run_unclear');
    logs.push(event('CURRENT_UNIT_ID', 'A', 10));
    expect(result()).toContain('player_stuck_loading');
    collectUnitStates([{ ...unitEvent('PLAYER', 'RUNNING', 10), id: 9 }], states);
    expect(result()).toContain('player_run_unclear');
  });

  it('uses progress from another visible unit and preserves the affected unit for inspection', () => {
    const states = collectUnitStates([loading]);
    collectUnitStates([{ ...unitEvent('RESPONSE_PROGRESS', 'some', 11), unitid: 2 }], states);
    const units = [{ id: 1, alias: 'A' }, { id: 2, alias: 'B' }] as Unit[];
    const result = evaluateLogStates([controller('RUNNING', 1)], units, states, 3);
    expect(result).toContainEqual(expect.objectContaining({
      code: 'player_run_unclear', severity: 'info', units: [{ id: 1, name: 'A', reason: expect.stringContaining('andere Aufgabe') }]
    }));
    expect(result.map(item => item.code)).not.toContain('player_stuck_loading');
  });

  it('keeps undated evidence separate from confirmed open states across pages', () => {
    const start = controller('RUNNING', 1);
    const end = controller('TERMINATED', 0);
    const running = unitEvent('PLAYER', 'RUNNING', 0);
    const items = rules([start, end], [loading, running]);
    expect(items.map(item => item.code)).toContain('player_run_unclear');
    expect(items.find(item => item.code === 'timestamp_zero')?.count).toBe(2);
    expect(matchesLogFilters(items, expandLogFilters(['review']))).toBe(false);
    expect(codes([start, end], [loading])).toContain('player_run_unclear');
    expect(codes([start], [loading, running])).not.toContain('player_stuck_loading');
    expect(codes([controller('RUNNING', 0)])).not.toContain('missing_termination');
    const states = collectUnitStates([running]);
    collectUnitStates([loading], states);
    expect(states.get(1)?.undatedActivity).toBe(true);
  });

  it('uses the same event order for a tied restart in the controller and player rules', () => {
    const end = event('CONTROLLER', 'TERMINATED', 2, 2);
    const start = event('CONTROLLER', 'RUNNING', 2, 3);
    const restarted = codes([start, end], [loading]);
    expect(restarted).toEqual(expect.arrayContaining(['termination_order_unknown', 'player_run_unclear']));
    expect(restarted).not.toContain('player_stuck_loading');
    const ended = codes([start, { ...end, id: 4 }], [loading]);
    expect(ended).toEqual(restarted);
    expect(ended).not.toContain('missing_termination');
  });

  it('does not count identical timestamps as separate starts', () => {
    const items = [1, 2, 2].map(ts => controller('LOADING', ts));
    expect(codes(items)).toContain('duplicate_start');
    expect(codes(items)).not.toContain('repeated_start');
  });

  it('labels estimated intervals crossing runs and separates the extended unit timeline', () => {
    const logs = [event('FOCUS', 'HAS_NOT', 0), event('FOCUS', 'HAS_NOT', 1), controller('LOADING', 3), controller('RUNNING', 5)];
    const hints = findSessionTimingAnomalies(logs, [], {
      longLoadingThresholdMs: 1, repeatedStartThreshold: 3, sessionSpanThresholdMs: 9, focusLostThresholdMs: 4
    }, [{ id: 1 } as Unit], collectUnitStates([loading]));
    expect(hints.map(item => item.code)).toEqual(['focus_interval_open', 'unit_time_span']);
    expect(hints[0].evidence).toMatch(/Offenes Intervall.*Sitzungsgrenze/);
  });

  it('keeps focus loss across session boundaries out of confirmed durations', () => {
    const logs = [event('FOCUS', 'HAS_NOT', 1), event('FOCUS', 'HAS', 10)];
    const thresholds = {
      longLoadingThresholdMs: 1, repeatedStartThreshold: 3, sessionSpanThresholdMs: 99, focusLostThresholdMs: 4
    };
    const session = {
      id: 1, bookletid: 1, loadcompletems: 0, ts: 5
    };
    expect(findSessionTimingAnomalies(logs, [session], thresholds).map(item => item.code)).toEqual(['focus_interval_open']);
    expect(findSessionTimingAnomalies(logs, [], thresholds).map(item => item.code)).toEqual(['focus_lost_long']);
    const second = [...logs, event('FOCUS', 'HAS_NOT', 12), event('CONNECTION', 'LOST', 17)];
    expect(findSessionTimingAnomalies(second, [], thresholds).map(item => item.code)).toEqual(['focus_lost_long', 'focus_interval_open']);
  });

  it('separates missing reports from incomplete presentation and response', () => {
    const logs = [controller('RUNNING', 1), event('CURRENT_UNIT_ID', ' A ', 2)];
    const states = [unitEvent('PRESENTATION_PROGRESS', 'some', 3), unitEvent('RESPONSE_PROGRESS', 'some', 4)];
    expect(codes(logs, states)).toEqual(['missing_termination', 'presentation_incomplete', 'response_incomplete']);
    expect(rules(logs, [states[0]])).toContainEqual(expect.objectContaining({
      code: 'progress_missing', units: [{ id: 1, name: 'A' }]
    }));
    expect(codes(logs, [...states, unitEvent('RESPONSE_PROGRESS', 'complete', 5)])).not.toContain('response_incomplete');
  });

  it('keeps contradictory and unknown progress as context across pages', () => {
    const logs = [controller('RUNNING', 1), controller('TERMINATED', 9)];
    const states = collectUnitStates([unitEvent('RESPONSE_PROGRESS', 'pending', 3)]);
    const check = () => evaluateLogStates(logs, [{ id: 1, name: 'A' } as Unit], states, 3).map(item => item.code);
    expect(check()).toContain('progress_unclear');
    collectUnitStates([unitEvent('RESPONSE_PROGRESS', 'complete', 4)], states);
    expect(check()).not.toContain('progress_unclear');
    collectUnitStates([unitEvent('RESPONSE_PROGRESS', 'none', 4)], states);
    expect(check()).toContain('progress_unclear');
    expect(check()).not.toContain('response_incomplete');
    collectUnitStates([unitEvent('RESPONSE_PROGRESS', 'some', 5)], states);
    expect(check()).toContain('response_incomplete');
    collectUnitStates([unitEvent('RESPONSE_PROGRESS', 'complete', 0)], states);
    expect(check()).toContain('progress_unclear');
    expect(check()).not.toContain('response_incomplete');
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
    expect(matchesLogFilters(rules(logs), expandLogFilters(['timer_never_finished']))).toBe(false);
    expect(matchesLogFilters(rules(logs), expandLogFilters(['last_timer_value_positive']))).toBe(true);
  });

  it('keeps three starts and high load times as context', () => {
    const starts = [1, 2, 3].map(ts => controller('LOADING', ts));
    expect(codes(starts.slice(0, 2))).not.toContain('repeated_start');
    expect(codes(starts)).toContain('repeated_start');
    const load = (ms: number) => findLoadingAnomalies(
      [{
        id: 1, bookletid: 1, loadcompletems: ms, ts: 1
      }], [], new Map(), {
        longLoadingThresholdMs: 30000, repeatedStartThreshold: 3, sessionSpanThresholdMs: 86400000, focusLostThresholdMs: 300000
      }
    );
    expect(load(29999)).toEqual([]);
    expect(load(30000)[0]).toMatchObject({ code: 'long_loading', severity: 'info' });
    expect(load(60000)[0]).toMatchObject({ code: 'very_long_loading', severity: 'info' });
  });
});
