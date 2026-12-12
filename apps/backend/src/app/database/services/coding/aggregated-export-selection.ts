import type { Repository } from 'typeorm';
import type { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import type { ResponseEntity } from '../../entities/response.entity';
import { EXCLUDED_STATUSES } from '../../utils/response-status-converter';
import { toManualCodingVariablePairKey } from '../../utils/manual-coding-candidate.util';

type IsExcluded = (bookletName: string, unitName: string) => boolean;

const getCurrentCodingTuplePresenceCondition = (
  responseAlias: string
): string => `(
  ${responseAlias}.autocoder_invalidated_version IS NOT NULL OR
  ${responseAlias}.code_v3 IS NOT NULL OR
  ${responseAlias}.score_v3 IS NOT NULL OR
  ${responseAlias}.code_v2 IS NOT NULL OR
  ${responseAlias}.score_v2 IS NOT NULL OR
  ${responseAlias}.code_v1 IS NOT NULL OR
  ${responseAlias}.score_v1 IS NOT NULL
)`;

const getCurrentAutocodingCandidateCondition = (
  responseAlias: string
): string => `(
  ${responseAlias}.autocoder_invalidated_version IS NOT NULL OR
  NOT EXISTS (
    SELECT 1
    FROM coding_job_unit current_autocoding_cju
    WHERE current_autocoding_cju.response_id = ${responseAlias}.id
  )
)`;

export function* selectAggregatedJobUnits(
  units: readonly CodingJobUnit[], manualVariables: ReadonlySet<string> | null, isExcluded: IsExcluded
) {
  for (const unit of units) {
    const { unit_name: unitName, variable_id: variableId, response } = unit;
    const booklet = response?.unit?.booklet;
    const person = booklet?.person;
    if (!person || !unitName || !variableId) continue;

    const bookletName = booklet.bookletinfo?.name || '';
    if (isExcluded(bookletName, unitName)) continue;
    if (response.status_v1 !== null && EXCLUDED_STATUSES.includes(response.status_v1)) continue;
    if (manualVariables && !manualVariables.has(toManualCodingVariablePairKey(unitName, variableId))) continue;

    yield {
      unit,
      person,
      unitName,
      bookletName,
      testPersonKey: `${person.login}_${person.code}`,
      compositeVariableKey: `${unitName}_${variableId}`
    };
  }
}

function* selectAutoResponses(responses: readonly ResponseEntity[], isExcluded: IsExcluded) {
  for (const resp of responses) {
    const booklet = resp.unit?.booklet;
    const person = booklet?.person;
    if (!person) continue;

    const unitName = resp.unit.name;
    const bookletName = booklet.bookletinfo?.name || '';
    if (unitName && isExcluded(bookletName, unitName)) continue;

    yield {
      resp,
      person,
      unitName,
      bookletName,
      testPersonKey: `${person.login}_${person.code}`,
      compositeVariableKey: `${unitName}_${resp.variableid}`
    };
  }
}

export async function loadAggregatedAutoResponses(repository: Repository<ResponseEntity>, workspaceId: number, isExcluded: IsExcluded) {
  const responses = await repository.createQueryBuilder('response')
    .innerJoinAndSelect('response.unit', 'unit')
    .innerJoinAndSelect('unit.booklet', 'booklet')
    .innerJoinAndSelect('booklet.person', 'person')
    .leftJoinAndSelect('booklet.bookletinfo', 'bookletinfo')
    .where('person.workspace_id = :workspaceId', { workspaceId })
    .andWhere(getCurrentAutocodingCandidateCondition('response'))
    .andWhere(getCurrentCodingTuplePresenceCondition('response'))
    .andWhere('response.status_v1 NOT IN (:...excludedStatuses)', { excludedStatuses: EXCLUDED_STATUSES })
    .getMany();
  return selectAutoResponses(responses, isExcluded);
}
