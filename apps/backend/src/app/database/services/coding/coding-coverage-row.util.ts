import type { SelectQueryBuilder } from 'typeorm';
import type { ResponseEntity } from '../../entities/response.entity';
import { DERIVE_ERROR_STATUS, MANUAL_CODING_DEFAULT_CANDIDATE_STATUSES } from '../../utils/manual-coding-candidate.util';

export interface CoverageResponse {
  responseId: number;
  unitName: string;
  variableId: string;
  value: string | null;
  codeV2: number | null;
  statusV2: number | null;
  statusV1: number | null;
  personLogin: string;
  personCode: string;
  personGroup: string;
  bookletName: string;
}

export type CoverageResponseRow = Omit<CoverageResponse, 'responseId' | 'codeV2' | 'statusV2' | 'statusV1'> & {
  responseId: number | string;
  codeV2: number | string | null;
  statusV2: number | string | null;
  statusV1: number | string | null;
};

export function mapCoverageRow(row: CoverageResponseRow): CoverageResponse {
  return {
    responseId: Number(row.responseId),
    value: row.value ?? null,
    codeV2: row.codeV2 === null || row.codeV2 === undefined ? null : Number(row.codeV2),
    statusV2: row.statusV2 === null || row.statusV2 === undefined ? null : Number(row.statusV2),
    statusV1: row.statusV1 === null || row.statusV1 === undefined ? null : Number(row.statusV1),
    variableId: row.variableId,
    unitName: row.unitName,
    bookletName: row.bookletName ?? '',
    personLogin: row.personLogin ?? '',
    personCode: row.personCode ?? '',
    personGroup: row.personGroup ?? ''
  };
}

// Only narrow the rows transferred to the service. Status totals include unknown variables.
export function filterCoverageCandidates(
  query: SelectQueryBuilder<ResponseEntity>,
  validVariables: ReadonlyMap<string, Set<string>>
): void {
  const units: string[] = [];
  const variables: string[] = [];
  validVariables.forEach((ids, name) => {
    ids.forEach(id => {
      units.push(name);
      variables.push(id);
    });
  });

  // Assigned derive errors do not require a matching definition. Keep non-ASCII names
  // for the existing JS check, since database and JS case folding can differ.
  query.andWhere(`(
    response.status_v1 = :coverageDeriveError
    OR octet_length(unit.name) <> char_length(unit.name)
    OR (upper(unit.name COLLATE "C"), response.variableid) IN (
      SELECT * FROM unnest(CAST(:coverageUnits AS text[]), CAST(:coverageVariables AS text[]))
    )
  )`, { coverageDeriveError: DERIVE_ERROR_STATUS, coverageUnits: units, coverageVariables: variables });
}

export async function countCoverageStatuses(query: SelectQueryBuilder<ResponseEntity>): Promise<{
  statusTotal: number; responseAnalysisRawCases: number;
}> {
  const counts = await query.select('COUNT(*)', 'statusTotal')
    .addSelect('COUNT(*) FILTER (WHERE response.status_v1 IN (:...candidateStatuses))', 'responseAnalysisRawCases')
    .setParameter('candidateStatuses', MANUAL_CODING_DEFAULT_CANDIDATE_STATUSES)
    .getRawOne<{ statusTotal: string; responseAnalysisRawCases: string }>();
  return {
    statusTotal: Number(counts?.statusTotal ?? 0),
    responseAnalysisRawCases: Number(counts?.responseAnalysisRawCases ?? 0)
  };
}
