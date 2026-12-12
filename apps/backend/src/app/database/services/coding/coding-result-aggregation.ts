import { Repository, SelectQueryBuilder } from 'typeorm';
import { ResponseEntity } from '../../entities/response.entity';
import { statusStringToNumber } from '../../utils/response-status-converter';
import { applyResolvedExclusionsToQuery, WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { getAggregationVariableKey } from './aggregation-metrics.util';

type Exclusions = Awaited<ReturnType<WorkspaceExclusionService['resolveExclusionsForQueries']>>;

export const buildAggregationUnitNameQuery = (
  responseRepository: Repository<ResponseEntity>,
  workspaceId: number,
  codedVariableIds: string[]
): SelectQueryBuilder<ResponseEntity> => responseRepository
  .createQueryBuilder('response')
  .distinct(true)
  .select('unit.name', 'unitName')
  .addSelect('response.variableid', 'variableId')
  .leftJoin('response.unit', 'unit')
  .leftJoin('unit.booklet', 'booklet')
  .leftJoin('booklet.bookletinfo', 'bookletinfo')
  .leftJoin('booklet.person', 'person')
  .where('person.workspace_id = :workspaceId', { workspaceId })
  .andWhere('person.consider = :consider', { consider: true })
  .andWhere('response.status_v1 IN (:...statuses)', {
    statuses: [
      statusStringToNumber('CODING_INCOMPLETE'),
      statusStringToNumber('INTENDED_INCOMPLETE')
    ]
  })
  .andWhere('response.variableid IN (:...codedVariableIds)', {
    codedVariableIds
  });

export async function loadAggregationSources(
  responseRepository: Repository<ResponseEntity>,
  workspaceExclusionService: WorkspaceExclusionService,
  workspaceId: number,
  codedResponseIds: number[]
) {
  const codedResponses = await responseRepository
    .createQueryBuilder('response')
    .leftJoinAndSelect('response.unit', 'unit')
    .leftJoin('unit.booklet', 'booklet')
    .leftJoin('booklet.person', 'person')
    .select([
      'response.id',
      'response.value',
      'response.variableid',
      'response.status_v2',
      'unit.id',
      'unit.name'
    ])
    .where('response.id IN (:...ids)', { ids: codedResponseIds })
    .getMany();

  const codedVariableIds = Array.from(new Set(
    codedResponses
      .map(response => response.variableid)
      .filter((variableId): variableId is string => Boolean(variableId))
  ));
  const unitNamesByVariable = new Map<string, Set<string>>();
  codedResponses.forEach(response => {
    if (!response.unit?.name || !response.variableid) {
      return;
    }
    const variableKey = getAggregationVariableKey(
      response.unit.name,
      response.variableid
    );
    const unitNames = unitNamesByVariable.get(variableKey) || new Set<string>();
    unitNames.add(response.unit.name);
    unitNamesByVariable.set(variableKey, unitNames);
  });

  const exclusions = await workspaceExclusionService
    .resolveExclusionsForQueries(workspaceId);
  if (codedVariableIds.length > 0) {
    const unitNameQuery = buildAggregationUnitNameQuery(
      responseRepository,
      workspaceId,
      codedVariableIds
    );
    applyResolvedExclusionsToQuery(unitNameQuery, exclusions, {
      parameterPrefix: 'aggregationSiblingUnits'
    });
    const unitNameRows: Array<{
      unitName: string;
      variableId: string;
    }> = await unitNameQuery.getRawMany();
    unitNameRows.forEach(row => {
      const variableKey = getAggregationVariableKey(
        row.unitName,
        row.variableId
      );
      if (!unitNamesByVariable.has(variableKey)) {
        return;
      }
      unitNamesByVariable.get(variableKey)?.add(row.unitName);
    });
  }

  return { codedResponses, exclusions, unitNamesByVariable };
}

export async function loadAggregationCandidates(
  responseRepository: Repository<ResponseEntity>,
  workspaceId: number,
  unitNames: string[],
  variableId: string,
  exclusions: Exclusions
) {
  const candidateQuery = responseRepository
    .createQueryBuilder('response')
    .leftJoinAndSelect('response.unit', 'unit')
    .leftJoin('unit.booklet', 'booklet')
    .leftJoin('booklet.bookletinfo', 'bookletinfo')
    .leftJoin('booklet.person', 'person')
    .select([
      'response.id',
      'response.value',
      'response.variableid',
      'response.status_v2',
      'response.code_v2',
      'response.score_v2',
      'unit.id',
      'unit.name'
    ])
    .where('person.workspace_id = :workspaceId', { workspaceId })
    .andWhere('person.consider = :consider', { consider: true })
    .andWhere('response.status_v1 IN (:...statuses)', {
      statuses: [
        statusStringToNumber('CODING_INCOMPLETE'),
        statusStringToNumber('INTENDED_INCOMPLETE')
      ]
    })
    .andWhere('unit.name IN (:...unitNames)', { unitNames })
    .andWhere('response.variableid = :variableId', { variableId });
  applyResolvedExclusionsToQuery(candidateQuery, exclusions, {
    parameterPrefix: 'aggregationSiblingCandidates'
  });
  return candidateQuery.getMany();
}
