import { Injectable, Logger, Inject } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Repository } from 'typeorm';
import { getErrorMessage, getErrorStack } from '../../../utils/error.util';
import { statusStringToNumber } from '../../utils/response-status-converter';
import { ResponseEntity } from '../../entities/response.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { WORKSPACE_FILE_METADATA_READER, type WorkspaceFileMetadataReader } from '../workspace/workspace-file-metadata-reader.token';
import {
  applyResolvedExclusionsToQuery,
  ResolvedWorkspaceExclusions,
  WorkspaceExclusionService
} from '../workspace/workspace-exclusion.service';
import { CodingJobService, ResponseMatchingFlag } from './coding-job.service';
import {
  countEffectiveManualCodingCases,
  getAggregationVariableKey,
  ManualCodingDeduplicationResponse,
  partitionResponsesByAggregationVariable
} from './aggregation-metrics.util';
import {
  buildManualCodingScope, ManualCodingScopeFromDb, ManualCodingVariableCaseCounts, ScopeCountRow
} from './manual-coding-scope';
import {
  createManualCodingVariableReferences,
  DERIVE_ERROR_STATUS
} from '../../utils/manual-coding-candidate.util';
import {
  applyNonCodingIssueReviewJobFilter,
  getNonCodingIssueReviewJobSqlCondition
} from './coding-job-type.util';

type SlimCodingResponse = {
  id: number;
  unitName: string;
  variableid: string;
  value: string | null;
  statusV1?: number | null;
  statusV2?: number | null;
  personLogin?: string | null;
  personCode?: string | null;
  personGroup?: string | null;
  bookletName?: string | null;
};

type VariableCaseInfo = {
  casesInJobs: number;
  availableCases: number;
  uniqueCasesAfterAggregation: number;
  availableCasesWithDeriveError?: number;
  uniqueCasesAfterAggregationWithDeriveError?: number;
};

export type ManualCodingVariableWithCaseInfo = {
  unitName: string;
  variableId: string;
  responseCount: number;
  deriveErrorResponseCount: number;
  casesInJobs: number;
  availableCases: number;
  uniqueCasesAfterAggregation: number;
  availableCasesWithDeriveError?: number;
  uniqueCasesAfterAggregationWithDeriveError?: number;
  isDerived: boolean;
  coderTrainingRequired: boolean;
};

@Injectable()
export class ManualCodingCasesService {
  private readonly logger = new Logger(ManualCodingCasesService.name);

  constructor(
    @InjectRepository(ResponseEntity)
    private responseRepository: Repository<ResponseEntity>,
    @InjectRepository(CodingJobUnit)
    private codingJobUnitRepository: Repository<CodingJobUnit>,
    @Inject(WORKSPACE_FILE_METADATA_READER) private workspaceFilesService: WorkspaceFileMetadataReader,
    private workspaceExclusionService: WorkspaceExclusionService,
    @Inject(CodingJobService) private readonly codingJobService: CodingJobService
  ) {}

  private prepareCoverage(variables: ManualCodingVariableCaseCounts[], includeDeriveErrorInCaseInfo: boolean) {
    const variableReferences = Array.from(variables.reduce((references, variable) => {
      const unitNames = variable.unitNameAliases?.length ?
        variable.unitNameAliases :
        [variable.unitName];
      unitNames.forEach(unitName => {
        const key = `${unitName}::${variable.variableId}`;
        references.set(key, {
          unitName,
          variableId: variable.variableId,
          ...(includeDeriveErrorInCaseInfo && variable.deriveErrorResponseCount > 0 ?
            { includeDeriveError: true } :
            {})
        });
      });
      return references;
    }, new Map<string, {
      unitName: string;
      variableId: string;
      includeDeriveError?: boolean;
    }>()).values());
    const derivedVariableMap = new Map<string, Set<string>>();
    variables
      .filter(variable => variable.isDerived)
      .forEach(variable => {
        const unitKey = variable.unitName.toUpperCase();
        const derivedVariables = derivedVariableMap.get(unitKey) || new Set<string>();
        derivedVariables.add(variable.variableId);
        derivedVariableMap.set(unitKey, derivedVariables);
      });
    return { variableReferences, derivedVariableMap };
  }

  /**
     * Enrich variables with case information (cases in jobs, available cases, and unique cases after aggregation)
     */
  async enrichVariablesWithCaseInfo(
    workspaceId: number,
    variables: ManualCodingVariableCaseCounts[],
    includeDeriveErrorInCaseInfo = false,
    excludeJobDefinitionId?: number
  ): Promise<ManualCodingVariableWithCaseInfo[]> {
    const caseInfoMap = await this.computeVariableCaseInfo(
      workspaceId,
      variables,
      includeDeriveErrorInCaseInfo,
      excludeJobDefinitionId
    );

    return variables.map(variable => {
      const key = getAggregationVariableKey(
        variable.unitName,
        variable.variableId
      );
      const caseInfo = caseInfoMap.get(key) || {
        casesInJobs: 0,
        availableCases: variable.responseCount,
        uniqueCasesAfterAggregation: variable.responseCount
      };

      return {
        unitName: variable.unitName,
        variableId: variable.variableId,
        responseCount: variable.responseCount,
        deriveErrorResponseCount: variable.deriveErrorResponseCount,
        isDerived: variable.isDerived,
        coderTrainingRequired: variable.coderTrainingRequired,
        ...caseInfo
      };
    });
  }

  /**
   * Compute total, assigned and available cases per variable on the same case level.
   * With duplicate aggregation active, raw response ids can outnumber effective coding
   * cases. Availability therefore has to be calculated per aggregation group.
   */
  private async computeVariableCaseInfo(
    workspaceId: number,
    variables: ManualCodingVariableCaseCounts[],
    includeDeriveErrorInCaseInfo = false,
    excludeJobDefinitionId?: number
  ): Promise<Map<string, VariableCaseInfo>> {
    const result = new Map<string, VariableCaseInfo>();

    if (variables.length === 0) {
      return result;
    }

    const aggregationThreshold = await this.codingJobService.getAggregationThreshold(workspaceId);

    const matchingFlags = await this.codingJobService.getResponseMatchingMode(workspaceId);
    const { variableReferences, derivedVariableMap } = this.prepareCoverage(variables, includeDeriveErrorInCaseInfo);
    const aggregationActive = aggregationThreshold !== null &&
      !matchingFlags.includes(ResponseMatchingFlag.NO_AGGREGATION);
    const slimResponses = aggregationActive ?
      await this.codingJobService.getSlimResponsesForVariableCoverage(
        workspaceId,
        variableReferences,
        matchingFlags,
        aggregationThreshold,
        derivedVariableMap
      ) as SlimCodingResponse[] :
      await this.codingJobService.getSlimResponsesForVariables(
        workspaceId,
        variableReferences
      ) as SlimCodingResponse[];
    const activeResponseIds = new Set(
      slimResponses
        .filter(response => (
          response.statusV2 !== statusStringToNumber('CODING_COMPLETE')
        ))
        .map(response => response.id)
    );
    const assignedResponseIds =
      await this.getAssignedResponseIds(
        workspaceId,
        slimResponses.map(response => response.id),
        excludeJobDefinitionId
      );

    const responsesByVariable = partitionResponsesByAggregationVariable(
      slimResponses,
      variables,
      response => ({
        unitName: response.unitName,
        variableId: response.variableid
      })
    );

    for (const variable of variables) {
      const key = getAggregationVariableKey(
        variable.unitName,
        variable.variableId
      );
      const varResponsesWithRequestedStatuses =
        responsesByVariable.get(key) || [];

      const countAggregatedCases = (responses: SlimCodingResponse[]) => {
        const responsesWithCaseFields: ManualCodingDeduplicationResponse[] =
          responses.map(response => ({
            ...response,
            responseId: response.id,
            variableId: response.variableid
          }));
        return countEffectiveManualCodingCases(
          responsesWithCaseFields,
          assignedResponseIds,
          matchingFlags,
          aggregationThreshold,
          derivedVariableMap,
          activeResponseIds
        );
      };

      const includeDeriveErrorForVariable = includeDeriveErrorInCaseInfo &&
        variable.deriveErrorResponseCount > 0;
      const regularVarResponses = includeDeriveErrorForVariable ?
        varResponsesWithRequestedStatuses.filter(response => response.statusV1 !== DERIVE_ERROR_STATUS) :
        varResponsesWithRequestedStatuses;
      const regularCaseInfo = countAggregatedCases(regularVarResponses);
      const deriveErrorCaseInfo = includeDeriveErrorForVariable ?
        countAggregatedCases(varResponsesWithRequestedStatuses) :
        null;

      result.set(key, {
        casesInJobs: regularCaseInfo.casesInJobs,
        availableCases: Math.max(0, regularCaseInfo.uniqueCases - regularCaseInfo.casesInJobs),
        uniqueCasesAfterAggregation: regularCaseInfo.uniqueCases,
        ...(deriveErrorCaseInfo ? {
          availableCasesWithDeriveError: Math.max(
            0,
            deriveErrorCaseInfo.uniqueCases - deriveErrorCaseInfo.casesInJobs
          ),
          uniqueCasesAfterAggregationWithDeriveError: deriveErrorCaseInfo.uniqueCases
        } : {})
      });
    }

    this.logger.log(
      `Computed case availability for ${variables.length} variables in workspace ${workspaceId}`
    );

    return result;
  }

  private async getAssignedResponseIds(
    workspaceId: number,
    responseIds: number[],
    excludeJobDefinitionId?: number
  ): Promise<Set<number>> {
    const result = new Set<number>();

    const uniqueResponseIds = Array.from(new Set(responseIds));
    if (uniqueResponseIds.length === 0) {
      return result;
    }

    const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId);
    const chunkSize = 5000;

    for (let offset = 0; offset < uniqueResponseIds.length; offset += chunkSize) {
      const responseIdChunk = uniqueResponseIds.slice(offset, offset + chunkSize);
      const query = this.codingJobUnitRepository
        .createQueryBuilder('cju')
        .select('DISTINCT cju.response_id', 'responseId')
        .leftJoin('cju.coding_job', 'coding_job')
        .where('coding_job.workspace_id = :workspaceId', { workspaceId })
        .andWhere('coding_job.training_id IS NULL')
        .andWhere('cju.response_id IN (:...responseIds)', {
          responseIds: responseIdChunk
        });

      if (
        excludeJobDefinitionId !== undefined &&
        excludeJobDefinitionId !== null
      ) {
        query.andWhere(
          '(coding_job.job_definition_id IS NULL OR coding_job.job_definition_id != :excludeJobDefinitionId)',
          { excludeJobDefinitionId }
        );
      }

      applyNonCodingIssueReviewJobFilter(
        query,
        'coding_job',
        'codingValidationAssignedResponsesReviewJobType'
      );
      applyResolvedExclusionsToQuery(query, exclusions, {
        unitNameExpression: 'cju.unit_name',
        bookletNameExpression: 'cju.booklet_name',
        parameterPrefix: `codingValidationAssignedResponses${offset}`
      });

      const rawResults = await query.getRawMany();

      rawResults.forEach(row => {
        const responseId = Number(row.responseId);
        if (!Number.isFinite(responseId)) {
          return;
        }

        result.add(responseId);
      });
    }

    return result;
  }

  async fetchManualCodingScopeFromDb(
    workspaceId: number,
    unitName?: string,
    trainingRequired?: boolean,
    includeDeriveErrorOnly = false
  ): Promise<ManualCodingScopeFromDb> {
    const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId);
    const scopedUnitNames = unitName ?
      await this.resolveUnitNameCaseAliases(
        workspaceId,
        unitName,
        exclusions
      ) :
      [];
    const countByStatus = (status: number) => {
      const qb = this.responseRepository
        .createQueryBuilder('response')
        .select('unit.name', 'unitName')
        .addSelect('response.variableid', 'variableId')
        .addSelect('COUNT(response.id)', 'responseCount')
        .leftJoin('response.unit', 'unit')
        .leftJoin('unit.booklet', 'booklet')
        .leftJoin('booklet.bookletinfo', 'bookletinfo')
        .leftJoin('booklet.person', 'person')
        .where('response.status_v1 = :status', { status })
        .andWhere('person.workspace_id = :workspace_id', { workspace_id: workspaceId })
        .andWhere('person.consider = :consider', { consider: true })
        // Exclude special/auto codes represented as negative code_v2 values.
        .andWhere('(response.code_v2 IS NULL OR response.code_v2 >= 0)')
        .groupBy('unit.name')
        .addGroupBy('response.variableid');

      if (scopedUnitNames.length > 0) {
        qb.andWhere('unit.name IN (:...scopedUnitNames)', {
          scopedUnitNames
        });
      }
      applyResolvedExclusionsToQuery(qb, exclusions);
      return qb.getRawMany<ScopeCountRow>();
    };

    const [incomplete, intended, errors] = await Promise.all([
      countByStatus(statusStringToNumber('CODING_INCOMPLETE')),
      countByStatus(statusStringToNumber('INTENDED_INCOMPLETE')),
      countByStatus(statusStringToNumber('DERIVE_ERROR'))
    ]);
    const [variables, derived, training, sources, instructions] = await Promise.all([
      this.workspaceFilesService.getUnitVariableMap(workspaceId),
      this.workspaceFilesService.getDerivedVariableMap(workspaceId),
      this.workspaceFilesService.getCoderTrainingRequiredVariableMap(workspaceId),
      this.workspaceFilesService.getDerivedVariablesBySourceMap(workspaceId),
      this.workspaceFilesService.getManualInstructionVariableMap(workspaceId)
    ]);
    return buildManualCodingScope(
      { incomplete, intended, errors },
      {
        variables, derived, training, sources, instructions
      },
      { trainingRequired, includeDeriveErrorOnly }
    );
  }

  private async resolveUnitNameCaseAliases(
    workspaceId: number,
    unitName: string,
    exclusions: ResolvedWorkspaceExclusions
  ): Promise<string[]> {
    const query = this.responseRepository
      .createQueryBuilder('response')
      .select('DISTINCT unit.name', 'unitName')
      .leftJoin('response.unit', 'unit')
      .leftJoin('unit.booklet', 'booklet')
      .leftJoin('booklet.bookletinfo', 'bookletinfo')
      .leftJoin('booklet.person', 'person')
      .where('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('person.consider = :consider', { consider: true })
      .andWhere('UPPER(unit.name) = UPPER(:unitName)', { unitName });
    applyResolvedExclusionsToQuery(query, exclusions, {
      parameterPrefix: 'unitNameCaseAliases'
    });
    const aliases = (await query.getRawMany<{ unitName: string }>())
      .map(row => row.unitName);

    return aliases.length > 0 ? Array.from(new Set(aliases)) : [unitName];
  }

  /**
     * Get the number of unique cases (response_ids) already assigned to coding jobs for each variable
     * This counts distinct response_ids to properly handle double-coding scenarios
     */
  async getVariableCasesInJobs(
    workspaceId: number
  ): Promise<Map<string, number>> {
    const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId);
    const query = this.codingJobUnitRepository
      .createQueryBuilder('cju')
      .select('cju.unit_name', 'unitName')
      .addSelect('cju.variable_id', 'variableId')
      .addSelect('COUNT(DISTINCT cju.response_id)', 'casesInJobs')
      .leftJoin('cju.coding_job', 'coding_job')
      .where('coding_job.workspace_id = :workspaceId', { workspaceId })
      .andWhere('coding_job.training_id IS NULL')
      .groupBy('cju.unit_name')
      .addGroupBy('cju.variable_id');
    applyNonCodingIssueReviewJobFilter(
      query,
      'coding_job',
      'codingValidationCasesInJobsReviewJobType'
    );
    applyResolvedExclusionsToQuery(query, exclusions, {
      unitNameExpression: 'cju.unit_name',
      bookletNameExpression: 'cju.booklet_name',
      parameterPrefix: 'codingValidationCasesInJobs'
    });
    const rawResults = await query.getRawMany();

    const casesInJobsMap = new Map<string, number>();

    rawResults.forEach(row => {
      const key = `${row.unitName}::${row.variableId}`;
      casesInJobsMap.set(key, parseInt(row.casesInJobs, 10));
    });

    this.logger.log(
      `Found cases in jobs for ${casesInJobsMap.size} variables in workspace ${workspaceId}`
    );

    return casesInJobsMap;
  }

  private async getDeriveErrorManualJobVariables(
    workspaceId: number
  ): Promise<Array<{ unitName: string; variableId: string }>> {
    const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId);
    const query = this.codingJobUnitRepository
      .createQueryBuilder('cju')
      .select('cju.unit_name', 'unitName')
      .addSelect('cju.variable_id', 'variableId')
      .innerJoin('cju.coding_job', 'coding_job')
      .innerJoin('cju.response', 'response')
      .where('coding_job.workspace_id = :workspaceId', { workspaceId })
      .andWhere('coding_job.training_id IS NULL')
      .andWhere('response.status_v1 = :deriveErrorStatus', {
        deriveErrorStatus: statusStringToNumber('DERIVE_ERROR')
      })
      .distinct(true);
    applyNonCodingIssueReviewJobFilter(
      query,
      'coding_job',
      'appliedResultsDeriveErrorVariablesReviewJobType'
    );

    applyResolvedExclusionsToQuery(query, exclusions, {
      unitNameExpression: 'cju.unit_name',
      bookletNameExpression: 'cju.booklet_name',
      parameterPrefix: 'appliedResultsDeriveErrorVariables'
    });

    const rawResults = await query.getRawMany<{ unitName: string; variableId: string }>();
    return rawResults.filter(row => row.unitName && row.variableId);
  }

  private async getAppliedResultsVariables(
    workspaceId: number,
    incompleteVariables: { unitName: string; variableId: string }[]
  ): Promise<Array<{ unitName: string; variableId: string }>> {
    const providedVariables = Array.isArray(incompleteVariables) ?
      incompleteVariables :
      [];
    const deriveErrorManualVariables = await this.getDeriveErrorManualJobVariables(workspaceId);
    return createManualCodingVariableReferences([
      ...providedVariables,
      ...deriveErrorManualVariables
    ]);
  }

  async getAppliedResultsCount(
    workspaceId: number,
    incompleteVariables: { unitName: string; variableId: string }[]
  ): Promise<number> {
    try {
      const providedVariables = Array.isArray(incompleteVariables) ?
        incompleteVariables :
        [];
      this.logger.log(
        `Getting applied results count for ${providedVariables.length} manual coding variables in workspace ${workspaceId}`
      );

      const appliedResultsVariables = await this.getAppliedResultsVariables(
        workspaceId,
        providedVariables
      );

      if (appliedResultsVariables.length === 0) {
        return 0;
      }

      let totalAppliedCount = 0;
      const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId);
      const batchSize = 50;
      for (let i = 0; i < appliedResultsVariables.length; i += batchSize) {
        const batch = appliedResultsVariables.slice(i, i + batchSize);

        const query = this.responseRepository
          .createQueryBuilder('response')
          .innerJoin('response.unit', 'unit')
          .innerJoin('unit.booklet', 'booklet')
          .innerJoin('booklet.bookletinfo', 'bookletinfo')
          .innerJoin('booklet.person', 'person')
          .where('person.workspace_id = :workspaceId', { workspaceId })
          .andWhere('person.consider = :consider', { consider: true })
          .andWhere(new Brackets(qb => {
            qb.where('response.status_v1 IN (:...sourceStatuses)', {
              sourceStatuses: [
                statusStringToNumber('CODING_INCOMPLETE'),
                statusStringToNumber('INTENDED_INCOMPLETE')
              ]
            }).orWhere(
              `response.status_v1 = :deriveErrorStatus
                AND EXISTS (
                  SELECT 1
                  FROM coding_job_unit manual_derive_cju
                  INNER JOIN coding_job manual_derive_cj
                    ON manual_derive_cj.id = manual_derive_cju.coding_job_id
                  WHERE manual_derive_cju.response_id = response.id
                    AND manual_derive_cj.training_id IS NULL
                    AND ${getNonCodingIssueReviewJobSqlCondition('manual_derive_cj')}
                )`,
              { deriveErrorStatus: statusStringToNumber('DERIVE_ERROR') }
            );
          }))
          .andWhere('response.status_v2 IN (:...targetStatuses)', {
            targetStatuses: [
              statusStringToNumber('CODING_COMPLETE'),
              statusStringToNumber('INVALID'),
              statusStringToNumber('CODING_ERROR')
            ]
          })
          .andWhere('(response.code_v2 IS NULL OR response.code_v2 >= 0)')
          .andWhere(new Brackets(qb => {
            batch.forEach((variable, index) => {
              const parameters = {
                [`appliedUnitName${index}`]: variable.unitName,
                [`appliedVariableId${index}`]: variable.variableId
              };
              const condition = `(UPPER(unit.name) = UPPER(:appliedUnitName${index}) AND response.variableid = :appliedVariableId${index})`;
              if (index === 0) {
                qb.where(condition, parameters);
              } else {
                qb.orWhere(condition, parameters);
              }
            });
          }));

        applyResolvedExclusionsToQuery(query, exclusions, { parameterPrefix: `appliedResults${i}` });

        const batchCount = await query.getCount();
        totalAppliedCount += batchCount;

        this.logger.debug(
          `Batch ${Math.floor(i / batchSize) + 1
          }: ${batchCount} applied results`
        );
      }

      this.logger.log(
        `Total applied results count for workspace ${workspaceId}: ${totalAppliedCount}`
      );
      return totalAppliedCount;
    } catch (error) {
      this.logger.error(
        `Error getting applied results count: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      throw new Error(
        'Could not get applied results count. Please check the database connection.'
      );
    }
  }
}
