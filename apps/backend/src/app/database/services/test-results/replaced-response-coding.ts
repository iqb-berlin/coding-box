import { Repository } from 'typeorm';
import { ResponseEntity } from '../../entities/response.entity';
import { UnitCodingPresence } from '../coding/coding-freshness.types';
import { codingPresenceSql } from '../coding/coding-freshness.util';
import { getNonCodingIssueReviewJobSqlCondition } from '../coding/coding-job-type.util';

/** Read graded assignments in the same statement snapshot as the cascading delete. */
export async function deleteReplacedResponses(
  repository: Repository<ResponseEntity>, unitId: number, subform: string, variables: string[]
): Promise<UnitCodingPresence & { deleted: number }> {
  const [result] = await repository.query<Array<UnitCodingPresence & { deleted: number }>>(`
    WITH removed AS (
      DELETE FROM response
      WHERE unitid = $1 AND subform = $2 AND variableid = ANY($3::text[])
      RETURNING id, (${codingPresenceSql('v1')}) AS v1,
        (${codingPresenceSql('v2')}) AS v2, (${codingPresenceSql('v3')}) AS v3
    ), graded_jobs AS (
      SELECT cj.id, COUNT(DISTINCT r.id)::int AS response_count
      FROM removed r
      JOIN coding_job_unit cju ON cju.response_id = r.id
      JOIN coding_job cj ON cj.id = cju.coding_job_id
      JOIN unit u ON u.id = $1
      JOIN booklet b ON b.id = u.bookletid
      JOIN persons p ON p.id = b.personid AND p.workspace_id = cj.workspace_id
      WHERE COALESCE(cju.workspace_id, cj.workspace_id) = cj.workspace_id
        AND cj.training_id IS NULL AND ${getNonCodingIssueReviewJobSqlCondition('cj')}
        AND (cju.code IS NOT NULL OR cju.score IS NOT NULL)
      GROUP BY cj.id
    ), marked_jobs AS (
      UPDATE coding_job cj SET freshness_status = 'stale_source', freshness_reason = 'RESULT_UPDATED',
        freshness_updated_at = now(), updated_at = now(),
        freshness_affected_units = GREATEST(cj.freshness_affected_units, 1),
        freshness_affected_responses = GREATEST(cj.freshness_affected_responses, graded_jobs.response_count)
      FROM graded_jobs WHERE cj.id = graded_jobs.id RETURNING cj.id
    )
    SELECT COUNT(*)::int AS deleted, COALESCE(BOOL_OR(v1), false) AS v1,
      COALESCE(BOOL_OR(v2), false) OR EXISTS (SELECT 1 FROM marked_jobs) AS v2,
      COALESCE(BOOL_OR(v3), false) AS v3
    FROM removed
  `, [unitId, subform, variables]);
  return result;
}
