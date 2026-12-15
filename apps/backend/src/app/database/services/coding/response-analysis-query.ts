import type { Repository, SelectQueryBuilder } from 'typeorm';
import type { ResponseEntity } from '../../entities/response.entity';
import { MANUAL_CODING_DEFAULT_CANDIDATE_STATUSES } from '../../utils/manual-coding-candidate.util';
import { applyResolvedExclusionsToQuery, type ResolvedWorkspaceExclusions } from '../workspace/workspace-exclusion-query.util';

// The action that codes empty answers must respect the same scope as the analysis.
export function createResponseAnalysisScope(
  repository: Repository<ResponseEntity>,
  workspaceId: number,
  exclusions: ResolvedWorkspaceExclusions
): SelectQueryBuilder<ResponseEntity> {
  const query = repository.createQueryBuilder('response')
    .innerJoin('response.unit', 'unit')
    .innerJoin('unit.booklet', 'booklet')
    .innerJoin('booklet.bookletinfo', 'bookletinfo')
    .innerJoin('booklet.person', 'person')
    .where('person.workspace_id = :workspaceId', { workspaceId })
    .andWhere('person.consider = :consider', { consider: true });
  applyResolvedExclusionsToQuery(query, exclusions);
  return query;
}

export function filterResponseAnalysisCandidates(
  query: SelectQueryBuilder<ResponseEntity>,
  defaultMirCode: number
): SelectQueryBuilder<ResponseEntity> {
  return query
    .andWhere('response.status_v1 IN (:...statuses)', { statuses: MANUAL_CODING_DEFAULT_CANDIDATE_STATUSES })
    .andWhere(
      '(response.code_v2 IS NULL OR (response.code_v2 != :aggregatedCode AND response.code_v2 != :emptyCode))',
      { aggregatedCode: -111, emptyCode: defaultMirCode }
    );
}
