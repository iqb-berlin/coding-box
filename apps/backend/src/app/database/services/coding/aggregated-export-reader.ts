import { Repository } from 'typeorm';
import type { AggregatedExportOptions } from './coding-export.types';
import { buildTrainingManagerExportRows } from './training-discussion-export-rows';
import { ResponseEntity } from '../../entities/response.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { applyResolvedExclusionsToQuery, WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { toManualCodingVariablePairKey } from '../../utils/manual-coding-candidate.util';
import { getCurrentCodingTuplePresenceCondition, getCurrentAutocodingCandidateCondition } from './coding-export.util';
import type { CodingExportQueryService } from './coding-export-query.service';

type Exclusions = Awaited<ReturnType<WorkspaceExclusionService['resolveExclusionsForQueries']>>;
type Variable = { unitName: string; variableId: string; bookletName?: string };

/** Per-export selection and pagination shared by the three spreadsheet layouts. */
export class AggregatedExportReader {
  constructor(
    private readonly options: AggregatedExportOptions,
    private readonly responseRepository: Repository<ResponseEntity>,
    private readonly codingJobUnitRepository: Repository<CodingJobUnit>,
    private readonly workspaceExclusionService: WorkspaceExclusionService,
    private readonly query: CodingExportQueryService
  ) {}

  private get scoped(): boolean {
    const { jobDefinitionIds, coderTrainingIds, coderIds } = this.options;
    return !!(jobDefinitionIds?.length || coderTrainingIds?.length || coderIds?.length);
  }

  private async selection() {
    const {
      workspaceId, jobDefinitionIds, coderTrainingIds, coderIds, excludeAutoCoded
    } = this.options;
    const isExcluded = await this.query.getExclusionChecker(workspaceId);
    const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId);

    let manualCodingVariableSet: Set<string> | null = null;
    if (excludeAutoCoded) {
      manualCodingVariableSet = await this.query.getManualCodingVariableSet(
        workspaceId,
        jobDefinitionIds,
        coderTrainingIds,
        coderIds
      );
    }

    const visible = (v: Variable) => !!v.unitName && !isExcluded(v.bookletName || '', v.unitName);
    const manual = (v: Variable) => visible(v) &&
      (!manualCodingVariableSet || manualCodingVariableSet.has(toManualCodingVariablePairKey(v.unitName, v.variableId)));
    return { exclusions, visible, manual };
  }

  private async autoVariables(exclusions: Exclusions): Promise<Variable[]> {
    if (this.options.excludeAutoCoded || this.scoped) return [];
    const { workspaceId } = this.options;
    const autoVariables = await this.responseRepository.createQueryBuilder('response')
      .innerJoin('response.unit', 'unit')
      .innerJoin('unit.booklet', 'booklet')
      .innerJoin('booklet.bookletinfo', 'bookletinfo')
      .innerJoin('booklet.person', 'person')
      .select('unit.name', 'unitName')
      .addSelect('response.variableid', 'variableId')
      .where('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('person.consider = :consider', { consider: true })
      .andWhere(getCurrentCodingTuplePresenceCondition('response'));
    applyResolvedExclusionsToQuery(autoVariables, exclusions);
    return autoVariables
      .groupBy('unit.name')
      .addGroupBy('response.variableid')
      .getRawMany();
  }

  async variables() {
    const {
      workspaceId, jobDefinitionIds, coderTrainingIds, coderIds
    } = this.options;
    const { exclusions, visible, manual } = await this.selection();
    const variableRecordsQuery = this.codingJobUnitRepository.createQueryBuilder('cju')
      .innerJoin('cju.coding_job', 'cj')
      .select('cju.unit_name', 'unitName')
      .addSelect('cju.variable_id', 'variableId')
      .where('cj.workspace_id = :workspaceId', { workspaceId });
    applyResolvedExclusionsToQuery(variableRecordsQuery, exclusions, {
      unitNameExpression: 'cju.unit_name',
      bookletNameExpression: 'cju.booklet_name'
    });

    this.query.applyJobFilters(variableRecordsQuery, jobDefinitionIds, coderTrainingIds, coderIds, 'cju');
    if (!coderTrainingIds?.length) {
      variableRecordsQuery.andWhere('cj.training_id IS NULL');
    }

    const variableRecords = await variableRecordsQuery
      .groupBy('cju.unit_name')
      .addGroupBy('cju.variable_id')
      .getRawMany();

    const variableUnitNames = new Map<string, string>();
    const add = (v: Variable) => variableUnitNames.set(`${v.unitName}_${v.variableId}`, v.unitName);
    variableRecords.filter(manual).forEach(add);
    (await this.autoVariables(exclusions)).filter(visible).forEach(add);
    return { sortedVariables: Array.from(variableUnitNames.keys()).sort(), variableUnitNames };
  }

  private async managerColumns(exclusions: Exclusions, manual: (v: Variable) => boolean, coderMapping: Map<string, string>) {
    const { workspaceId, coderTrainingIds, anonymizeCoders } = this.options;
    const columns: string[] = [];
    if (!coderTrainingIds?.length) return columns;
    const managerVariablePairs = await this.responseRepository.createQueryBuilder('resp')
      .innerJoin('resp.unit', 'unit')
      .innerJoin('unit.booklet', 'booklet')
      .leftJoin('booklet.bookletinfo', 'bookletinfo')
      .innerJoin('coder_training_discussion_result', 'ctdr', 'ctdr.response_id = resp.id')
      .select('unit.name', 'unitName')
      .addSelect('bookletinfo.name', 'bookletName')
      .addSelect('resp.variableid', 'variableId')
      .addSelect('ctdr.training_id', 'trainingId')
      .addSelect('ctdr.response_id', 'responseId')
      .where('ctdr.workspace_id = :workspaceId', { workspaceId })
      .andWhere('ctdr.training_id IN (:...coderTrainingIds)', { coderTrainingIds });
    applyResolvedExclusionsToQuery(managerVariablePairs, exclusions, {
      unitAlias: 'unit',
      bookletInfoAlias: 'bookletinfo'
    });
    const managerVariablePairRows = await managerVariablePairs
      .getRawMany();

    const managerDiscussionMap = await this.query.getTrainingDiscussionResultsMap(
      workspaceId,
      coderTrainingIds,
      Array.from(new Set(
        managerVariablePairRows
          .map(pair => parseInt(pair.responseId, 10))
          .filter(responseId => !Number.isNaN(responseId))
      ))
    );

    managerVariablePairRows.forEach(pair => {
      if (!manual(pair)) return;

      const caseKey = `${parseInt(pair.trainingId, 10)}|${parseInt(pair.responseId, 10)}`;
      const discussion = managerDiscussionMap.get(caseKey);
      if (!discussion?.managerUsername) return;

      const displayCoderName = anonymizeCoders ?
        (coderMapping.get(discussion.managerUsername) || discussion.managerUsername) :
        discussion.managerUsername;
      columns.push(`${pair.unitName}_${pair.variableId}_${displayCoderName}`);
    });
    return columns;
  }

  async columns() {
    const {
      workspaceId, jobDefinitionIds, coderTrainingIds, coderIds, anonymizeCoders
    } = this.options;
    const { exclusions, visible, manual } = await this.selection();
    const { coderMapping } = await this.query.getAggregatedExportCoders(this.options);

    // 2. Get all variable-coder pairs for columns
    const variableCoderPairsQuery = this.codingJobUnitRepository.createQueryBuilder('cju')
      .innerJoin('cju.coding_job', 'cj')
      .innerJoin('cj.codingJobCoders', 'cjc')
      .innerJoin('cjc.user', 'user')
      .select('cju.unit_name', 'unitName')
      .addSelect('cju.variable_id', 'variableId')
      .addSelect('user.username', 'userName')
      .where('cj.workspace_id = :workspaceId', { workspaceId });
    applyResolvedExclusionsToQuery(variableCoderPairsQuery, exclusions, {
      unitNameExpression: 'cju.unit_name',
      bookletNameExpression: 'cju.booklet_name'
    });

    this.query.applyJobFilters(variableCoderPairsQuery, jobDefinitionIds, coderTrainingIds, coderIds, 'cju');
    if (!coderTrainingIds?.length) {
      variableCoderPairsQuery.andWhere('cj.training_id IS NULL');
    }

    const variableCoderPairs = await variableCoderPairsQuery
      .groupBy('cju.unit_name')
      .addGroupBy('cju.variable_id')
      .addGroupBy('user.username')
      .getRawMany();

    const colSet = new Set<string>();
    variableCoderPairs.filter(manual).forEach(v => {
      const cName = anonymizeCoders ? coderMapping.get(v.userName)! : v.userName;
      colSet.add(`${v.unitName}_${v.variableId}_${cName}`);
    });
    (await this.managerColumns(exclusions, manual, coderMapping)).forEach(name => colSet.add(name));
    (await this.autoVariables(exclusions)).filter(visible).forEach(v => {
      colSet.add(`${v.unitName}_${v.variableId}_Autocoder`);
    });
    return { sortedColumns: Array.from(colSet).sort(), coderMapping };
  }

  async persons(): Promise<{ id: string; login: string; code: string; group: string; bookletName?: string }[]> {
    const {
      workspaceId, jobDefinitionIds, coderTrainingIds, coderIds, doubleCodingMethod
    } = this.options;
    const personResultsQuery = this.responseRepository.createQueryBuilder('resp')
      .innerJoin('resp.unit', 'unit')
      .innerJoin('unit.booklet', 'booklet')
      .innerJoin('booklet.person', 'person')
      .select('person.id', 'id')
      .addSelect('MAX(person.login)', 'login')
      .addSelect('MAX(person.code)', 'code')
      .addSelect('MAX(person.group)', 'group')
      .where('person.workspace_id = :workspaceId', { workspaceId });

    if (doubleCodingMethod !== 'new-column-per-coder') {
      personResultsQuery.leftJoin('booklet.bookletinfo', 'bookletinfo').addSelect('MAX(bookletinfo.name)', 'bookletName');
    }
    if (this.scoped) {
      personResultsQuery.innerJoin('coding_job_unit', 'cju', 'cju.response_id = resp.id')
        .innerJoin('cju.coding_job', 'cj');
      this.query.applyJobFilters(personResultsQuery, jobDefinitionIds, coderTrainingIds, coderIds, 'cju');
      if (!coderTrainingIds?.length) {
        personResultsQuery.andWhere('cj.training_id IS NULL');
      }
    }

    const personResults = await personResultsQuery
      .groupBy('person.id')
      .orderBy('MAX(person.login)', 'ASC')
      .addOrderBy('MAX(person.code)', 'ASC')
      .getRawMany();

    if (personResults.length) return personResults;
    if (doubleCodingMethod !== 'new-row-per-variable') {
      throw new Error(this.query.getNoCodingResultsMessage(this.scoped));
    }
    throw new Error(
      this.scoped ?
        'Keine Kodierergebnisse für den gewählten Job-/Training-/Kodierer-Filter nach Anwendung der Exportregeln gefunden' :
        'Keine Kodierergebnisse für diesen Workspace nach Anwendung der Exportregeln gefunden'
    );
  }

  async batch(batchPersonIds: string[]) {
    const {
      workspaceId, jobDefinitionIds, coderTrainingIds, coderIds, excludeAutoCoded, includeResponseValues
    } = this.options;
    const withScores = this.options.doubleCodingMethod === 'new-row-per-variable';
    const manualCodingQuery = this.codingJobUnitRepository.createQueryBuilder('cju')
      .innerJoin('cju.coding_job', 'cj')
      .innerJoin('cju.response', 'resp')
      .innerJoin('resp.unit', 'unit')
      .innerJoin('unit.booklet', 'booklet')
      .innerJoin('booklet.person', 'person')
      .leftJoin('cj.codingJobCoders', 'cjc')
      .leftJoin('cjc.user', 'user')
      .select('person.id', 'personId')
      .addSelect('cju.unit_name', 'unitName')
      .addSelect('cju.variable_id', 'variableId')
      .addSelect('cju.code', 'cju_code')
      .addSelect('cju.coding_issue_option', 'coding_issue_option')
      .addSelect('resp.code_v3', 'code_v3')
      .addSelect('resp.autocoder_invalidated_version', 'autocoder_invalidated_version')
      .addSelect('resp.code_v2', 'code_v2')
      .addSelect('resp.code_v1', 'code_v1')
      .addSelect('cju.notes', 'notes')
      .addSelect('user.username', 'username')
      .addSelect('cj.id', 'jobId')
      .addSelect('cj.training_id', 'trainingId')
      .addSelect('cj.missings_profile_id', 'missingsProfileId')
      .addSelect('cju.response_id', 'responseId')
      .where('person.id IN (:...ids)', { ids: batchPersonIds });

    if (withScores) {
      manualCodingQuery
        .addSelect('cju.score', 'cju_score')
        .addSelect('resp.score_v3', 'score_v3')
        .addSelect('resp.score_v2', 'score_v2')
        .addSelect('resp.score_v1', 'score_v1')
        .addSelect(includeResponseValues ? 'resp.value' : "''", 'responseValue');
    }
    this.query.applyJobFilters(manualCodingQuery, jobDefinitionIds, coderTrainingIds, coderIds, 'cju');
    if (!coderTrainingIds?.length) {
      manualCodingQuery.andWhere('cj.training_id IS NULL');
    }

    const manualCoding = await manualCodingQuery.getRawMany();
    if ((coderTrainingIds?.length || 0) > 0 && manualCoding.length > 0) {
      const responseIds = Array.from(new Set(
        manualCoding
          .map(row => parseInt(row.responseId, 10))
          .filter(responseId => !Number.isNaN(responseId))
      ));

      const discussionResultMap = await this.query.getTrainingDiscussionResultsMap(workspaceId, coderTrainingIds, responseIds);
      manualCoding.push(...buildTrainingManagerExportRows(manualCoding, discussionResultMap));
    }

    const autoCoding = (excludeAutoCoded || this.scoped) ? [] : await this.autoCoding(batchPersonIds, withScores && !!includeResponseValues);
    return { manualCoding, autoCoding };
  }

  private autoCoding(batchPersonIds: string[], includeResponseValues: boolean) {
    return this.responseRepository.createQueryBuilder('resp')
      .innerJoin('resp.unit', 'unit')
      .innerJoin('unit.booklet', 'booklet')
      .innerJoin('booklet.person', 'person')
      .select('person.id', 'personId')
      .addSelect('unit.name', 'unitName')
      .addSelect('resp.variableid', 'variableId')
      .addSelect(includeResponseValues ? 'resp.value' : "''", 'responseValue')
      .addSelect('resp.code_v3', 'code_v3')
      .addSelect('resp.score_v3', 'score_v3')
      .addSelect('resp.autocoder_invalidated_version', 'autocoder_invalidated_version')
      .addSelect('resp.code_v2', 'code_v2')
      .addSelect('resp.score_v2', 'score_v2')
      .addSelect('resp.code_v1', 'code_v1')
      .addSelect('resp.score_v1', 'score_v1')
      .where('person.id IN (:...ids)', { ids: batchPersonIds })
      .andWhere(getCurrentAutocodingCandidateCondition('resp'))
      .andWhere(getCurrentCodingTuplePresenceCondition('resp'))
      .getRawMany();
  }
}

export type AggregatedBatch = Awaited<ReturnType<AggregatedExportReader['batch']>>;
