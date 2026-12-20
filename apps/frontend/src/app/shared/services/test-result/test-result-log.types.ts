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
  units?: { id: number; name: string; reason?: string }[];
}

export interface LogAnomalyDashboardSummary {
  totalBooklets: number;
  bookletsWithLogs?: number;
  affectedBooklets: number;
  reviewWithResponses?: number;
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
