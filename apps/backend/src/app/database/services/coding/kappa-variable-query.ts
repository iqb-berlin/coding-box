import {
  EntityManager, Repository, SelectQueryBuilder
} from 'typeorm';
import { manualMissingIdsByIssueOptionId } from '../../../../../../../api-dto/coding/manual-missing';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { CodingJobCoder } from '../../entities/coding-job-coder.entity';
import { readPostgresQueryBatches } from '../shared/postgres-query-batches.util';
import {
  applyResolvedExclusionsToQuery, WorkspaceExclusionService
} from '../workspace/workspace-exclusion.service';
import { MissingsProfilesService, ResolvedMissingValue, SnapshotMissingResolver } from './missings-profiles.service';
import { applyNonCodingIssueReviewJobFilter } from './coding-job-type.util';
import {
  type ReviewCoderResult, CoderResultIndex, toNullableNumber
} from './double-coding-result';
import {
  type JobDefinitionBundleScope, getJobDefinitionScopeClause,
  hasScopeFilters
} from './double-coding-review-scope';
import type { KappaCalculationLevel } from './cohens-kappa.types';

type KappaCodedVariableRow = {
  responseId: number | string;
  unitName: string;
  variableId: string;
  variableAnchor: string | null;
  personLogin: string;
  personCode: string;
  personGroup: string;
  bookletName: string | null;
  coderId: number | string;
  coderName: string | null;
  jobId: number | string;
  jobName: string | null;
  jobDefinitionId: number | string | null;
  trainingId: number | string | null;
  trainingLabel: string | null;
  missingsProfileId: number | string | null;
  code: number | string | null;
  codingIssueOption: number | string | null;
  score: number | string | null;
  notes: string | null;
  supervisorComment: string | null;
  codedAt: Date | string;
};

export type KappaVariable = {
  responseId: number;
  unitName: string;
  variableId: string;
  variableAnchor: string;
  personLogin: string;
  personCode: string;
  personGroup: string;
  bookletName: string;
  coderResults: Array<Omit<ReviewCoderResult, 'codingIssueOption' | 'supervisorComment'>>;
};

interface KappaQueryOptions {
  workspaceId: number;
  excludeTrainings: boolean;
  jobDefinitionIds: number[];
  coderTrainingIds: number[];
  coderIds: number[];
  calculationLevel: KappaCalculationLevel;
  filters: { unitName?: string; variableId?: string };
  exclusions: Awaited<ReturnType<WorkspaceExclusionService['resolveExclusionsForQueries']>>;
  scopedJobDefinitionBundleScope: JobDefinitionBundleScope;
}

function buildKappaQuery(repository: Repository<CodingJobUnit>, options: KappaQueryOptions) {
  const { workspaceId, calculationLevel } = options;
  const query = repository
    .createQueryBuilder('cju')
    .innerJoin('cju.coding_job', 'cj')
    .innerJoin(
      subQuery => subQuery
        .select('single_cjc.coding_job_id', 'coding_job_id')
        .addSelect('MIN(single_cjc.user_id)', 'user_id')
        .from(CodingJobCoder, 'single_cjc')
        .groupBy('single_cjc.coding_job_id')
        .having('COUNT(DISTINCT single_cjc.user_id) = 1'),
      'single_coder_job',
      'single_coder_job.coding_job_id = cj.id'
    )
    .innerJoin('cj.codingJobCoders', 'cjc')
    .leftJoin('cjc.user', 'coder_user')
    .leftJoin('cj.training', 'training')
    .select('cju.response_id', 'responseId')
    .addSelect('cju.unit_name', 'unitName')
    .addSelect('cju.variable_id', 'variableId')
    .addSelect('cju.variable_anchor', 'variableAnchor')
    .addSelect('cju.person_login', 'personLogin')
    .addSelect('cju.person_code', 'personCode')
    .addSelect('cju.person_group', 'personGroup')
    .addSelect('cju.booklet_name', 'bookletName')
    .addSelect('cjc.user_id', 'coderId')
    .addSelect('coder_user.username', 'coderName')
    .addSelect('cju.coding_job_id', 'jobId')
    .addSelect('cj.name', 'jobName')
    .addSelect('cj.job_definition_id', 'jobDefinitionId')
    .addSelect('cj.training_id', 'trainingId')
    .addSelect('training.label', 'trainingLabel')
    .addSelect('cj.missings_profile_id', 'missingsProfileId')
    .addSelect('cju.code', 'code')
    .addSelect('cju.coding_issue_option', 'codingIssueOption')
    .addSelect('cju.score', 'score')
    .addSelect('cju.notes', 'notes')
    .addSelect('cju.supervisor_comment', 'supervisorComment')
    .addSelect('COALESCE(cju.updated_at, cju.created_at)', 'codedAt')
    .where('cj.workspace_id = :workspaceId', { workspaceId })
    .andWhere(
      calculationLevel === 'score' ?
        '(cju.score IS NOT NULL OR cju.code < 0 OR cju.coding_issue_option IN (-3, -4))' :
        '(cju.code IS NOT NULL OR cju.coding_issue_option IN (-3, -4))'
    )
    .orderBy('cju.unit_name', 'ASC')
    .addOrderBy('cju.variable_id', 'ASC')
    .addOrderBy('cju.person_login', 'ASC')
    .addOrderBy('cju.response_id', 'ASC')
    .addOrderBy('cjc.user_id', 'ASC')
    .addOrderBy('cju.id', 'ASC')
    .addOrderBy('cjc.id', 'ASC');
  applyKappaFilters(query, options);
  return query;
}

function applyKappaFilters(query: SelectQueryBuilder<CodingJobUnit>, options: KappaQueryOptions): void {
  const {
    filters, excludeTrainings, jobDefinitionIds, coderTrainingIds, coderIds, scopedJobDefinitionBundleScope, exclusions
  } = options;
  // Keep the former strict JS comparison: non-scalar or NUL-containing values
  // cannot match a PostgreSQL text value. Do not bind those values to PostgreSQL.
  const cannotMatchText = [filters.unitName, filters.variableId].some(value => (
    value && (typeof value !== 'string' || value.includes('\0'))
  ));
  if (cannotMatchText) {
    query.andWhere('1 = 0');
  } else {
    if (filters.unitName) {
      query.andWhere('cju.unit_name = :kappaUnitName', { kappaUnitName: filters.unitName });
    }
    if (filters.variableId) {
      query.andWhere('cju.variable_id = :kappaVariableId', { kappaVariableId: filters.variableId });
    }
  }

  applyNonCodingIssueReviewJobFilter(
    query,
    'cj',
    'kappaCodedVariablesReviewJobType'
  );

  if (excludeTrainings) {
    query.andWhere('cj.training_id IS NULL');
  }

  if (hasScopeFilters(jobDefinitionIds, coderTrainingIds)) {
    const scopeClauses: string[] = [];

    if (jobDefinitionIds.length) {
      scopeClauses.push(getJobDefinitionScopeClause(
        'cj',
        'cju',
        'kappaJobDefinitionIds',
        'kappaJobDefinitionBundleIds',
        scopedJobDefinitionBundleScope.bundleIds
      ));
      query.setParameter('kappaJobDefinitionIds', jobDefinitionIds);
      if (scopedJobDefinitionBundleScope.bundleIds.length) {
        query.setParameter('kappaJobDefinitionBundleIds', scopedJobDefinitionBundleScope.bundleIds);
      }
    }

    if (coderTrainingIds.length) {
      scopeClauses.push('cj.training_id IN (:...kappaCoderTrainingIds)');
      query.setParameter('kappaCoderTrainingIds', coderTrainingIds);
    }

    query.andWhere(`(${scopeClauses.join(' OR ')})`);
  }

  if (coderIds.length) {
    query.andWhere('cjc.user_id IN (:...kappaCoderIds)', { kappaCoderIds: coderIds });
  }

  applyResolvedExclusionsToQuery(query, exclusions, {
    unitNameExpression: 'cju.unit_name',
    bookletNameExpression: 'cju.booklet_name',
    parameterPrefix: 'kappaCodedVariables'
  });
}

function resolveKappaCodeAndScore(
  code: number | null,
  score: number | null,
  codingIssueOption: number | null,
  missingsProfileId: number | null,
  cache: Map<string, ResolvedMissingValue>,
  resolveMissing: SnapshotMissingResolver
): { code: number | null; score: number | null } {
  if (code === -1 || code === -2) {
    return { code: null, score: null };
  }

  const missingId = manualMissingIdsByIssueOptionId.get(code ?? 0) ??
    manualMissingIdsByIssueOptionId.get(codingIssueOption ?? 0);
  if (missingId) {
    const cacheKey = `${missingsProfileId ?? 'default'}:id:${missingId}`;
    let missing = cache.get(cacheKey);
    if (!missing) {
      missing = resolveMissing(missingsProfileId, { id: missingId });
      cache.set(cacheKey, missing);
    }
    return {
      code: missing.code,
      score: missing.score
    };
  }

  if (code !== null && code < 0) {
    const cacheKey = `${missingsProfileId ?? 'default'}:code:${code}`;
    let missing = cache.get(cacheKey);
    if (!missing) {
      missing = resolveMissing(missingsProfileId, { code });
      cache.set(cacheKey, missing);
    }
    return {
      code: missing.code,
      score: missing.score
    };
  }

  return { code, score };
}

export async function loadKappaVariables(
  repository: Repository<CodingJobUnit>,
  profiles: MissingsProfilesService,
  options: KappaQueryOptions
): Promise<KappaVariable[]> {
  const { workspaceId, calculationLevel } = options;
  const query = buildKappaQuery(repository, options);
  const batchSize = 5000;
  const groups = new Map<string, Omit<KappaVariable, 'coderResults'> & { coderResults: ReviewCoderResult[] }>();
  const coderResults = new CoderResultIndex(calculationLevel);
  const missingValueCache = new Map<string, ResolvedMissingValue>();
  let resolveMissing: SnapshotMissingResolver | undefined;
  const prepareSnapshot = async (manager: EntityManager) => {
    resolveMissing = await profiles.getMissingResolverForSnapshot(workspaceId, manager);
  };
  for await (const rows of readPostgresQueryBatches<KappaCodedVariableRow>(query, batchSize, prepareSnapshot)) {
    for (const row of rows) {
      const responseId = Number(row.responseId);
      const coderId = Number(row.coderId);
      const codeAndScore = resolveKappaCodeAndScore(
        toNullableNumber(row.code),
        toNullableNumber(row.score),
        toNullableNumber(row.codingIssueOption),
        toNullableNumber(row.missingsProfileId),
        missingValueCache,
        resolveMissing!
      );
      const hasCalculationLevelValue = calculationLevel === 'score' ?
        codeAndScore.score !== null :
        codeAndScore.code !== null;
      if (!hasCalculationLevelValue) {
        continue;
      }

      const itemKey = JSON.stringify([responseId, row.unitName, row.variableId]);
      if (!groups.has(itemKey)) {
        groups.set(itemKey, {
          responseId,
          unitName: row.unitName,
          variableId: row.variableId,
          variableAnchor: row.variableAnchor || row.variableId,
          personLogin: row.personLogin,
          personCode: row.personCode,
          personGroup: row.personGroup,
          bookletName: row.bookletName || '',
          coderResults: []
        });
      }

      const group = groups.get(itemKey)!;
      const coderResult: ReviewCoderResult = {
        coderId,
        coderName: row.coderName || `Coder ${coderId}`,
        jobId: Number(row.jobId),
        jobName: row.jobName || '',
        jobDefinitionId: row.jobDefinitionId === null ? null : Number(row.jobDefinitionId),
        trainingId: row.trainingId === null ? null : Number(row.trainingId),
        trainingLabel: row.trainingLabel,
        codingIssueOption: toNullableNumber(row.codingIssueOption),
        code: codeAndScore.code,
        score: codeAndScore.score,
        notes: row.notes,
        supervisorComment: row.supervisorComment || null,
        codedAt: new Date(row.codedAt)
      };

      coderResults.add(group.coderResults, coderResult);
    }
  }

  return Array.from(groups.values()).map(group => ({
    ...group,
    coderResults: group.coderResults.map(result => ({
      coderId: result.coderId,
      coderName: result.coderName,
      jobId: result.jobId,
      jobName: result.jobName,
      jobDefinitionId: result.jobDefinitionId,
      trainingId: result.trainingId,
      trainingLabel: result.trainingLabel,
      code: result.code,
      score: result.score,
      notes: result.notes,
      codedAt: result.codedAt
    }))
  }));
}
