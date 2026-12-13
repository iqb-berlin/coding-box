export interface PersonTestResult {
  id: number;
  name: string;
  navigationStatus: 'complete' | 'incomplete' | 'no_logs' | null;
  shortestRunDurationMs: number | null;
  logs: {
    id: number;
    bookletid: number;
    ts: string;
    parameter: string;
    key: string;
  }[];
  units: {
    id: number;
    name: string;
    alias: string | null;
    results: {
      id: number;
      unitid: number;
      variableid: string;
      status: string;
      value: string;
      subform: string;
      code?: number | null;
      score?: number | null;
      codedstatus?: string;
    }[];
    tags: {
      id: number;
      unitId: number;
      tag: string;
      color?: string;
      createdAt: Date;
    }[];
  }[];
}

export interface UnitLogRow {
  id: number;
  unitid: number;
  ts: string;
  key: string;
  parameter: string;
}

export type BookletLogRow = PersonTestResult['logs'][number];

export interface BookletSessionRow {
  id: number;
  browser: string;
  os: string;
  screen: string;
  ts: string;
}

export interface BookletLogsForUnitResponse {
  navigationStatus: PersonTestResult['navigationStatus'];
  bookletId: number;
  logs: BookletLogRow[];
  sessions: BookletSessionRow[];
  units: {
    id: number;
    bookletid: number;
    name: string;
    alias: string | null;
    logs: UnitLogRow[];
  }[];
}
