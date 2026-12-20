import { In, type Repository } from 'typeorm';
import type { JobDefinition } from '../../entities/job-definition.entity';
import type { VariableBundle } from '../../entities/variable-bundle.entity';

export type JobDefinitionBundleScope = {
  bundleIds: number[];
  variableKeysByBundleId: Map<number, Set<string>>;
};

export function hasScopeFilters(jobDefinitionIds?: number[], coderTrainingIds?: number[]): boolean {
  return !!(jobDefinitionIds?.length || coderTrainingIds?.length);
}

function getBundleVariableKey(unitName: string, variableId: string): string {
  return `${unitName}::${variableId}`;
}

function getCodingResultSignatureSql(codingJobUnitAlias: string): string {
  return `${codingJobUnitAlias}.code::text || ':' || COALESCE(${codingJobUnitAlias}.score::text, 'NULL')`;
}

function getReviewResultPreferenceOrderSql(codingJobUnitAlias: string, codingJobAlias: string): string {
  return [
    `(${codingJobUnitAlias}.supervisor_comment IS NOT NULL) DESC`,
    `(${codingJobUnitAlias}.code IS NOT NULL) DESC`,
    `(${codingJobAlias}.training_id IS NULL) DESC`,
    `(${codingJobAlias}.job_definition_id IS NOT NULL) DESC`,
    `${codingJobUnitAlias}.created_at DESC`
  ].join(', ');
}

export function getDedupedReviewResultsSql(
  scopedJobDefinitionBundleIds: number[],
  jobDefinitionIds?: number[],
  coderTrainingIds?: number[],
  excludeTrainings = false
): string {
  const whereClauses = [
    'cju_dedup.response_id = cju.response_id',
    'cj_dedup.workspace_id = :workspaceId'
  ];

  if (excludeTrainings) {
    whereClauses.push('cj_dedup.training_id IS NULL');
  }

  if (hasScopeFilters(jobDefinitionIds, coderTrainingIds)) {
    const scopeClauses: string[] = [];

    if (jobDefinitionIds?.length) {
      scopeClauses.push(getJobDefinitionScopeClause(
        'cj_dedup',
        'cju_dedup',
        'jobDefinitionIds',
        'jobDefinitionBundleIds',
        scopedJobDefinitionBundleIds
      ));
    }

    if (coderTrainingIds?.length) {
      scopeClauses.push('cj_dedup.training_id IN (:...coderTrainingIds)');
    }

    whereClauses.push(`(${scopeClauses.join(' OR ')})`);
  }

  const preferenceOrderSql = getReviewResultPreferenceOrderSql('cju_dedup', 'cj_dedup');

  return `SELECT selected_review_results.user_id, selected_review_results.code, selected_review_results.signature
    FROM (
      SELECT dedup_coder.user_id,
        (ARRAY_AGG(cju_dedup.code ORDER BY ${preferenceOrderSql}))[1] AS code,
        (ARRAY_AGG(${getCodingResultSignatureSql('cju_dedup')} ORDER BY ${preferenceOrderSql}))[1] AS signature
      FROM coding_job_unit cju_dedup
      INNER JOIN coding_job cj_dedup
        ON cj_dedup.id = cju_dedup.coding_job_id
      INNER JOIN (
        SELECT single_cjc.coding_job_id, MIN(single_cjc.user_id) AS user_id
        FROM coding_job_coder single_cjc
        GROUP BY single_cjc.coding_job_id
        HAVING COUNT(DISTINCT single_cjc.user_id) = 1
      ) dedup_coder
        ON dedup_coder.coding_job_id = cj_dedup.id
      WHERE ${whereClauses.join(' AND ')}
      GROUP BY dedup_coder.user_id
    ) selected_review_results`;
}

export function getJobDefinitionScopeClause(
  codingJobAlias: string,
  codingJobUnitAlias: string,
  jobDefinitionParamName: string,
  bundleParamName: string,
  scopedJobDefinitionBundleIds: number[]
): string {
  const directClause = `${codingJobAlias}.job_definition_id IN (:...${jobDefinitionParamName})`;

  if (scopedJobDefinitionBundleIds.length === 0) {
    return directClause;
  }

  return `(${directClause} OR (${codingJobAlias}.job_definition_id IS NULL AND ${codingJobAlias}.training_id IS NULL AND EXISTS (
    SELECT 1
    FROM coding_job_variable_bundle scope_cjvb
    INNER JOIN job_definitions scope_jd
      ON scope_jd.id IN (:...${jobDefinitionParamName})
      AND scope_jd.workspace_id = ${codingJobAlias}.workspace_id
    INNER JOIN variable_bundle scope_vb
      ON scope_vb.id = scope_cjvb.variable_bundle_id
      AND scope_vb.workspace_id = ${codingJobAlias}.workspace_id
    WHERE scope_cjvb.coding_job_id = ${codingJobAlias}.id
    AND scope_cjvb.variable_bundle_id IN (:...${bundleParamName})
    AND COALESCE(scope_vb.variables, '[]'::jsonb) @> jsonb_build_array(jsonb_build_object(
      'unitName', ${codingJobUnitAlias}.unit_name,
      'variableId', ${codingJobUnitAlias}.variable_id
    ))
  )))`;
}

function isBundleVariableIncluded(
  scope: JobDefinitionBundleScope,
  bundleId: number,
  unitName: string,
  variableId: string
): boolean {
  return scope.variableKeysByBundleId.get(bundleId)?.has(
    getBundleVariableKey(unitName, variableId)
  ) ?? false;
}

export function isIncludedByScope(
  jobDefinitionId: number | undefined,
  trainingId: number | undefined,
  jobDefinitionIds?: number[],
  coderTrainingIds?: number[],
  codingJobBundleIds: number[] = [],
  scopedJobDefinitionBundleScope: JobDefinitionBundleScope = {
    bundleIds: [],
    variableKeysByBundleId: new Map()
  },
  unitName: string = '',
  variableId: string = ''
): boolean {
  if (!hasScopeFilters(jobDefinitionIds, coderTrainingIds)) {
    return true;
  }

  const matchesJobDefinition = !!(jobDefinitionIds?.length && jobDefinitionId && jobDefinitionIds.includes(jobDefinitionId));
  const matchesTraining = !!(coderTrainingIds?.length && trainingId && coderTrainingIds.includes(trainingId));
  const matchesLegacyBundleJobDefinition = !!(
    jobDefinitionIds?.length &&
    !jobDefinitionId &&
    !trainingId &&
    scopedJobDefinitionBundleScope.bundleIds.length > 0 &&
    codingJobBundleIds.some(bundleId => isBundleVariableIncluded(
      scopedJobDefinitionBundleScope,
      bundleId,
      unitName,
      variableId
    ))
  );

  return matchesJobDefinition || matchesTraining || matchesLegacyBundleJobDefinition;
}

export async function getJobDefinitionBundleScope(
  jobDefinitionRepository: Repository<JobDefinition>,
  variableBundleRepository: Repository<VariableBundle>,
  workspaceId: number,
  jobDefinitionIds?: number[]
): Promise<JobDefinitionBundleScope> {
  if (!jobDefinitionIds?.length) {
    return {
      bundleIds: [],
      variableKeysByBundleId: new Map()
    };
  }

  const definitions = await jobDefinitionRepository.find({
    where: {
      id: In(jobDefinitionIds),
      workspace_id: workspaceId
    },
    select: { assigned_variable_bundles: true }
  });

  const bundleIds = new Set<number>();

  definitions.forEach(definition => {
    (definition.assigned_variable_bundles || []).forEach(bundle => {
      if (!Number.isInteger(bundle.id) || bundle.id <= 0) {
        return;
      }

      bundleIds.add(bundle.id);
    });
  });

  const variableKeysByBundleId = new Map<number, Set<string>>();
  if (bundleIds.size > 0) {
    const bundles = await variableBundleRepository.find({
      where: {
        id: In(Array.from(bundleIds)),
        workspace_id: workspaceId
      },
      select: { id: true, variables: true }
    });

    bundles.forEach(bundle => {
      variableKeysByBundleId.set(
        bundle.id,
        new Set((bundle.variables || []).map(variable => getBundleVariableKey(
          variable.unitName,
          variable.variableId
        )))
      );
    });
  }

  return {
    bundleIds: Array.from(bundleIds),
    variableKeysByBundleId
  };
}
