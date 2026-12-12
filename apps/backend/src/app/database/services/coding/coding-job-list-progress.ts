import type { SelectQueryBuilder } from 'typeorm';
import type { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import {
  normalizedUnitSql, ResolvedWorkspaceExclusions
} from '../workspace/workspace-exclusion-query.util';
import type { JobProgress } from './coding-job-list.util';

type ProgressRow = Record<'jobId' | 'total' | 'coded' | 'open', string | number>;
type ProgressScope = { workspaceId: number; jobIds: number[]; exclusions: ResolvedWorkspaceExclusions };

function applyProgressExclusions(query: SelectQueryBuilder<CodingJobUnit>, scopes: ProgressScope[]): void {
  const units = scopes.flatMap(({ workspaceId, exclusions }) => (
    exclusions.globalIgnoredUnits.map(unitId => ({ workspaceId, unitId }))
  ));
  const booklets = scopes.flatMap(({ workspaceId, exclusions }) => (
    exclusions.ignoredBooklets.map(bookletId => ({ workspaceId, bookletId }))
  ));
  const pairs = scopes.flatMap(({ workspaceId, exclusions }) => (
    exclusions.testletIgnoredUnits.map(({ bookletId, unitId }) => ({ workspaceId, bookletId, unitId }))
  ));
  if (!units.length && !booklets.length && !pairs.length) return;

  // Older job units can have a null workspace_id. Their job always owns the exclusion rules.
  query.innerJoin('cju.coding_job', 'job');
  const unit = normalizedUnitSql('cju.unit_name');
  const booklet = 'UPPER(cju.booklet_name)';

  // UNNEST zips the arrays by position, keeping the bind count independent of the number of exclusions.
  if (units.length) {
    query.andWhere(`(job.workspace_id, ${unit}) NOT IN (
      SELECT * FROM unnest(CAST(:unitWorkspaces AS int[]), CAST(:ignoredUnits AS text[]))
    )`, {
      unitWorkspaces: units.map(u => u.workspaceId),
      ignoredUnits: units.map(u => u.unitId)
    });
  }
  if (booklets.length) {
    query.andWhere(`(job.workspace_id, ${booklet}) NOT IN (
      SELECT * FROM unnest(CAST(:bookletWorkspaces AS int[]), CAST(:ignoredBooklets AS text[]))
    )`, {
      bookletWorkspaces: booklets.map(b => b.workspaceId),
      ignoredBooklets: booklets.map(b => b.bookletId)
    });
  }
  if (pairs.length) {
    query.andWhere(`(job.workspace_id, ${booklet}, ${unit}) NOT IN (
      SELECT * FROM unnest(CAST(:pairWorkspaces AS int[]), CAST(:pairBooklets AS text[]), CAST(:pairUnits AS text[]))
    )`, {
      pairWorkspaces: pairs.map(p => p.workspaceId),
      pairBooklets: pairs.map(p => p.bookletId),
      pairUnits: pairs.map(p => p.unitId)
    });
  }
}

export async function loadJobProgress(
  query: SelectQueryBuilder<CodingJobUnit>,
  scopes: ProgressScope[]
): Promise<Map<number, JobProgress>> {
  const progress = new Map<number, JobProgress>();
  const jobIds = scopes.flatMap(scope => scope.jobIds);
  if (!jobIds.length) return progress;

  query.where('cju.coding_job_id = ANY(:jobIds)', { jobIds });
  applyProgressExclusions(query, scopes);
  const rows = await query
    .select('cju.coding_job_id', 'jobId')
    .addSelect('COUNT(*)', 'total')
    .addSelect('COUNT(*) FILTER (WHERE cju.code IS NOT NULL)', 'coded')
    .addSelect('COUNT(*) FILTER (WHERE cju.is_open = true)', 'open')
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
