import { Brackets, SelectQueryBuilder } from 'typeorm';
import type { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import {
  applyResolvedExclusionsToQuery, ResolvedWorkspaceExclusions
} from '../workspace/workspace-exclusion-query.util';
import type { JobProgress } from './coding-job-list.util';

type ProgressRow = Record<'jobId' | 'total' | 'coded' | 'open', string | number>;
type ProgressScope = { jobIds: number[]; exclusions: ResolvedWorkspaceExclusions };

function progressFilter(scopes: ProgressScope[]): Brackets {
  return new Brackets(filter => {
    const unrestricted: number[] = [];
    scopes.forEach(({ jobIds, exclusions }, index) => {
      const { globalIgnoredUnits, ignoredBooklets, testletIgnoredUnits } = exclusions;
      if (!globalIgnoredUnits.length && !ignoredBooklets.length && !testletIgnoredUnits.length) {
        for (const id of jobIds) unrestricted.push(id);
        return;
      }

      // Each OR branch owns both its job ids and its exclusion parameters.
      const prefix = `progress${index}`;
      filter.orWhere(new Brackets(scope => {
        scope.where(`cju.coding_job_id = ANY(:${prefix}Jobs)`, { [`${prefix}Jobs`]: jobIds });
        applyResolvedExclusionsToQuery(scope, exclusions, {
          unitNameExpression: 'cju.unit_name',
          bookletNameExpression: 'cju.booklet_name',
          parameterPrefix: prefix
        });
      }));
    });
    if (unrestricted.length) {
      filter.orWhere('cju.coding_job_id = ANY(:unrestricted)', { unrestricted });
    }
  });
}

export async function loadJobProgress(
  query: SelectQueryBuilder<CodingJobUnit>,
  scopes: ProgressScope[]
): Promise<Map<number, JobProgress>> {
  const progress = new Map<number, JobProgress>();
  if (!scopes.some(scope => scope.jobIds.length)) return progress;

  const rows = await query
    .select('cju.coding_job_id', 'jobId')
    .addSelect('COUNT(*)', 'total')
    .addSelect('COUNT(*) FILTER (WHERE cju.code IS NOT NULL)', 'coded')
    .addSelect('COUNT(*) FILTER (WHERE cju.is_open = true)', 'open')
    .where(progressFilter(scopes))
    .groupBy('cju.coding_job_id')
    .getRawMany<ProgressRow>();

  for (const row of rows) {
    const total = Number(row.total || 0);
    const coded = Number(row.coded || 0);
    progress.set(Number(row.jobId), {
      progress: total > 0 ? Math.round((Math.min(total, coded) / total) * 100) : 0,
      coded,
      total,
      open: Number(row.open || 0)
    });
  }
  return progress;
}
