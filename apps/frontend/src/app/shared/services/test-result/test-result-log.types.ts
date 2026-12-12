export interface FlatTestResultResponseRow {
  bookletId: number;
  responseId: number;
  unitId: number;
  personId: number;
  code: string;
  group: string;
  login: string;
  booklet: string;
  unit: string;
  bookletUnitName?: string;
  response: string;
  responseStatus: string;
  responseValue: string;
  tags: string[];
  hasImportedLogs?: boolean;
  logAnomalies?: LogAnomalySummary[];
}

export type LogAnomalySeverity = 'critical' | 'warning' | 'info';

export interface LogAnomalySummary {
  code: string;
  severity: LogAnomalySeverity;
  label: string;
  evidence: string;
  count: number;
}

export interface LogAnomalyDashboardSummary {
  totalBooklets: number;
  bookletsWithLogs?: number;
  affectedBooklets: number;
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
  maxSeverity: LogAnomalySeverity;
  anomalies: LogAnomalySummary[];
}

export interface LogAnomalyDetailsResponse {
  total: number;
  data: LogAnomalyDetailRow[];
}
