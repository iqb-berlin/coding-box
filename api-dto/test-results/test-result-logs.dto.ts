export interface UnitLogRow {
  id: number;
  unitid: number;
  ts: string;
  key: string;
  parameter: string;
}

export interface BookletLogRow {
  id: number;
  bookletid: number;
  ts: string;
  key: string;
  parameter: string;
}

export interface BookletSessionRow {
  id: number;
  browser: string;
  os: string;
  screen: string;
  ts: string;
}

export interface BookletLogsForUnitResponse {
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
