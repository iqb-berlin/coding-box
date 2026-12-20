import {
  TestResultsDeletePreviewDto,
  TestResultsTimestampSource
} from '../../../../../../../api-dto/test-results/test-results-deletion.dto';

export interface PersonWhere {
  code: string;
  login: string;
  workspace_id: number;
  consider: boolean;
  group?: string;
}

export type ResponseSearchSortBy =
  'unitname' |
  'variableid' |
  'value' |
  'codedstatus' |
  'code' |
  'score' |
  'person_code' |
  'person_login' |
  'person_group' |
  'booklet_id';

export type ResponseSearchSortDirection = 'asc' | 'desc';

export const EFFECTIVE_CODING_STATUS_OUTPUT_ALIAS = 'effective_coding_status_output';

export type WorkspaceOverviewStats = {
  testPersons: number;
  testGroups: number;
  uniqueBooklets: number;
  uniqueUnits: number;
  uniqueResponses: number;
  responseStatusCounts: Record<string, number>;
  sessionBrowserCounts: Record<string, number>;
  sessionOsCounts: Record<string, number>;
  sessionScreenCounts: Record<string, number>;
};

export type QuickSearchResultKind = 'person' | 'booklet' | 'unit' | 'response';

export type QuickSearchResultItem = {
  kind: QuickSearchResultKind;
  id: number;
  label: string;
  secondaryLabel?: string;
  personId?: number;
  personLogin?: string;
  personCode?: string;
  personGroup?: string;
  bookletId?: number;
  bookletName?: string;
  unitId?: number;
  unitName?: string;
  unitAlias?: string | null;
  responseId?: number;
  variableId?: string;
  responseValue?: string;
  responseStatus?: string;
};

export type QuickSearchResult = {
  query: string;
  limit: number;
  persons: QuickSearchResultItem[];
  booklets: QuickSearchResultItem[];
  units: QuickSearchResultItem[];
  responses: QuickSearchResultItem[];
  totals: Record<QuickSearchResultKind, number>;
  hasMoreResponses?: boolean;
};

export type FlatFrequenciesResult = Record<
  string,
  {
    total: number;
    values: Array<{ value: string; count: number; p: number }>;
  }
>;

export type LogAnomalySeverity = 'critical' | 'warning' | 'info';

export type LogAnomalyCode =
  | 'controller_error'
  | 'controller_error_unclear'
  | 'player_stuck_loading'
  | 'focus_interval_open'
  | 'missing_termination'
  | 'termination_order_unknown'
  | 'end_not_recorded'
  | 'connection_lost'
  | 'timestamp_zero'
  | 'player_loading_exceeds_running'
  | 'repeated_start'
  | 'long_loading'
  | 'unit_duration_long'
  | 'unit_duration_very_long'
  | 'timer_left_on_exit'
  | 'controller_error_earlier'
  | 'very_long_loading'
  | 'focus_lost_long'
  | 'presentation_incomplete'
  | 'response_incomplete'
  | 'progress_missing'
  | 'progress_unclear'
  | 'timer_zero_not_recorded'
  | 'navigation_not_recorded'
  | 'debug_command'
  | 'session_span_long'
  | 'orphan_logs'
  | 'booklet_logs_missing'
  | 'player_run_unclear'
  | 'duplicate_start'
  | 'unit_time_span';

export interface LogAnomalySummary {
  code: LogAnomalyCode;
  noLogs?: boolean;
  severity: LogAnomalySeverity;
  label: string;
  evidence: string;
  count: number;
  units?: { id: number; name: string; reason?: string }[];
}

export interface LogAnomalyThresholds {
  longLoadingThresholdMs: number;
  focusLostThresholdMs: number;
  sessionSpanThresholdMs: number;
  repeatedStartThreshold: number;
}

export interface TextSearchFilter {
  value: string;
  exact: boolean;
}

export interface LogAnomalyDashboardSummary {
  totalBooklets: number;
  bookletsWithLogs: number;
  affectedBooklets: number;
  reviewWithResponses: number;
  criticalBooklets: number;
  warningBooklets: number;
  infoBooklets: number;
  totalAnomalyRules: number;
  totalAnomalyEvents: number;
  byCode: Record<string, number>;
}

export interface LogAnomalyDetailRow {
  bookletId: number;
  booklet: string;
  personId: number;
  code: string;
  group: string;
  login: string;
  hasResponses: boolean;
  maxSeverity: LogAnomalySeverity;
  anomalies: LogAnomalySummary[];
}

export interface LogAnomalyDetailsResponse {
  total: number;
  withResponses: number;
  data: LogAnomalyDetailRow[];
}

export interface TestResultsExportFilters {
  groupNames?: string[];
  bookletNames?: string[];
  unitNames?: string[];
  personIds?: number[];
  includeLogAnomalies?: boolean;
  logThresholds?: Partial<LogAnomalyThresholds>;
}

export type TestResultsDeleteTargetKind = 'persons' | 'booklets' | 'units';

export interface TestResultsDeleteTargets {
  kind: TestResultsDeleteTargetKind;
  ids: number[];
  preview: TestResultsDeletePreviewDto;
}

export interface ResponseCleanupTargetRow {
  responseId: number;
  unitId: number;
  personId: number;
  personCode: string;
  personLogin: string;
  personGroup: string;
  bookletId: number;
  bookletName: string;
  unitName: string;
  variableId: string;
  subform: string | null;
  value: string | null;
  answeredAt: number | null;
  timestampSource: TestResultsTimestampSource;
}

export interface ResponseCleanupTargets {
  responseIds: number[];
  unitIds: number[];
  preview: TestResultsDeletePreviewDto;
}

export interface NormalizedResponseCleanupRequest {
  unitNames: string[];
  answeredBefore: number | null;
  answeredFrom: number | null;
  variableIds: string[];
  subforms: string[];
}

export interface DeleteDependencySnapshot {
  bookletIds: number[];
  unitIds: number[];
  responseIds: number[];
  bookletInfoIds: number[];
}

export interface LogDeleteSnapshot {
  bookletIds: number[];
  unitIds: number[];
}

export interface LogDeleteCounts {
  bookletLogs: number;
  unitLogs: number;
  sessions: number;
}

export type LogAnomalySessionRow = {
  id: number;
  bookletid: number;
  ts: number | null;
  loadcompletems: number | null;
};

export interface FlatResponseFilterCriteria {
  code?: string;
  group?: string;
  login?: string;
  booklet?: string;
  unit?: string;
  response?: string;
  responseStatus?: string;
  responseValue?: string;
  tags?: string;
  geogebra?: string;
  audioLow?: string;
  audioLowThreshold?: number | string;
  shortProcessing?: string;
  shortProcessingThresholdMs?: number | string;
  longLoading?: string;
  longLoadingThresholdMs?: number | string;
  processingDurations?: string;
  processingDurationThresholdMs?: number | string;
  unitProgress?: string;
  sessionBrowsers?: string;
  sessionOs?: string;
  sessionScreens?: string;
  sessionIds?: string;
}

export interface FlatResponseFilterOptions {
  codes: string[];
  groups: string[];
  logins: string[];
  booklets: string[];
  units: string[];
  responses: string[];
  responseStatuses: string[];
  tags: string[];
  processingDurations: string[];
  unitProgresses: string[];
  sessionBrowsers: string[];
  sessionOs: string[];
  sessionScreens: string[];
  sessionIds: string[];
}

export interface FlatResponseOptions extends FlatResponseFilterCriteria {
  page: number;
  limit: number;
  hasValue?: string;
  processingDurationMin?: string;
  processingDurationMax?: string;
  logAnomalies?: string;
  includeLogAnomalies?: string;
  focusLostThresholdMs?: number | string;
  sessionSpanThresholdMs?: number | string;
  repeatedStartThreshold?: number | string;
  regexSearch?: boolean;
}

export type FlatResponseRow = {
  bookletId: number;
  responseId: number;
  unitId: number;
  personId: number;
  code: string;
  group: string;
  login: string;
  booklet: string;
  unit: string;
  response: string;
  responseStatus: string;
  responseValue: string;
  tags: string[];
  hasImportedLogs?: boolean;
  logAnomalies: LogAnomalySummary[];
};
export type FlatResponseResult = [FlatResponseRow[], number];
