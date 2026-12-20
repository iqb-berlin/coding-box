import { FlatTestResultResponseRow } from '../../../shared/services/test-result/test-result.service';

export type FlatResponseRow = FlatTestResultResponseRow;

export interface FlatResponseFilters {
  code: string;
  group: string;
  login: string;
  booklet: string;
  unit: string;
  response: string;
  responseStatus: string;
  responseValue: string;
  tags: string;
  geogebra: boolean;
  audioLow: boolean;
  nonEmptyResponse: boolean;
  sessionFilter: boolean;
  shortProcessing: boolean;
  unknownDuration?: boolean;
  longLoading: boolean;
  longUnitDuration?: boolean;
  logAnomalies: string;
}

export interface BookletLog {
  id: number;
  bookletid: number;
  ts: string;
  parameter: string;
  key: string;
}

export interface BookletSession {
  id: number;
  browser: string;
  os: string;
  screen: string;
  ts: string;
}

export interface UnitLog {
  id: number;
  unitid: number;
  ts: string;
  key: string;
  parameter: string;
}

export interface UnitFromPersonTestResults {
  id: number;
  bookletid: number;
  name: string;
  alias: string | null;
  logs?: UnitLog[];
}

export interface BookletFromPersonTestResults {
  id: number;
  name: string;
  logs: BookletLog[];
  sessions?: BookletSession[];
  units: UnitFromPersonTestResults[];
}

export type FlatTableMediaFilter =
  | 'geogebra'
  | 'audioLow'
  | 'nonEmptyResponse'
  | 'sessionFilter'
  | 'unknownDuration'
  | 'shortProcessing'
  | 'longLoading'
  | 'longUnitDuration'
  | 'processingDuration'
  | 'unitProgressComplete'
  | 'missingNavigation'
  | 'noLogs'
  | 'logAny'
  | keyof typeof LOG_FILTERS;

export const LOG_FILTERS = {
  logReview: 'review',
  logCritical: 'critical',
  logTechnical: 'technical',
  logIncomplete: 'incomplete',
  logConnectionLost: 'connection_lost',
  logTimer: 'timer_left_on_exit',
  logFocus: 'focus_lost_long',
  logDebug: 'debug_command',
  logReloads: 'repeated_start',
  logMissingBooklet: 'booklet_logs_missing',
  logUnclear: 'player_run_unclear',
  logDuplicate: 'duplicate_start',
  logUnitSpan: 'unit_time_span',
  logSpan: 'session_span_long',
  logError: 'controller_error',
  logEarlier: 'controller_error_earlier',
  logPlayer: 'player_stuck_loading',
  logOpen: 'missing_termination',
  logMissingTime: 'timestamp_zero',
  logLongLoad: 'long_loading',
  logLongUnit: 'unit_duration_long',
  logVeryLongUnit: 'unit_duration_very_long',
  logVeryLongLoad: 'very_long_loading',
  logNavigation: 'navigation_not_recorded',
  logUnclearError: 'controller_error_unclear',
  logUnclearFocus: 'focus_interval_open',
  logEndOrder: 'termination_order_unknown',
  logEndContext: 'end_not_recorded',
  logLoadingBalance: 'player_loading_exceeds_running',
  logTimerZero: 'timer_zero_not_recorded',
  logPresentation: 'presentation_incomplete',
  logResponse: 'response_incomplete',
  logProgressMissing: 'progress_missing',
  logProgressUnclear: 'progress_unclear',
  logNoStart: 'orphan_logs'
} as const;

export type RegexFlatResponseFilterField =
  | 'code'
  | 'group'
  | 'login'
  | 'booklet'
  | 'unit'
  | 'response';

export const REGEX_FLAT_RESPONSE_FILTER_FIELDS: RegexFlatResponseFilterField[] = [
  'code',
  'group',
  'login',
  'booklet',
  'unit',
  'response'
];

export const SPECIFIC_LOG_MEDIA_FILTERS = Object.keys(LOG_FILTERS) as Array<keyof typeof LOG_FILTERS>;
