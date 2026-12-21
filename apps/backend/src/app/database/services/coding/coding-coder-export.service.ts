import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { getCurrentManualCoding, buildCoderNameMapping, mapCodeForExport } from '../../../utils/coding-utils';
import { generateUniqueWorksheetName } from '../../../utils/excel-utils';
import { ResponseEntity } from '../../entities/response.entity';
import { CodingJob } from '../../entities/coding-job.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { applyResolvedExclusionsToQuery, WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { createExclusionMatcher } from '../workspace/workspace-exclusion-query.util';
import { toManualCodingVariablePairKey } from '../../utils/manual-coding-candidate.util';
import { CoderExportOptions, CoderJobRawRow, CoderExportJob } from './coding-export.types';
import { createStreamingWorkbookTarget, getStreamingWorkbookBuffer } from './coding-export.util';
import { CodingExportQueryService } from './coding-export-query.service';
import { CodingExportFormattingService } from './coding-export-formatting.service';
import { CodingExportReplayService } from './coding-export-replay.service';

type Exclusions = Awaited<ReturnType<WorkspaceExclusionService['resolveExclusionsForQueries']>>;
interface CoderBatch {
  workspaceId: number;
  exclusions: Exclusions;
  batchIds: number[];
  manualCodingVariableSet: Set<string> | null;
  outputCommentsInsteadOfCodes: boolean;
}

interface Variable {
  unitName: string;
  variableId: string;
  bookletName: string;
}

type PersonCells = Map<string, Variable & { value: string | number }>;

function variableKey({ unitName, variableId }: Variable): string {
  return JSON.stringify([unitName, variableId]);
}

function includedVariable(variable: Variable, manual: Set<string> | null) {
  return variable.unitName && variable.variableId &&
    (!manual || manual.has(toManualCodingVariablePairKey(variable.unitName, variable.variableId)));
}

function setCell(
  people: Map<number, PersonCells>, source: Variable & { pId: string | number }, value: string | number
) {
  const pid = Number(source.pId);
  const cells: PersonCells = people.get(pid) ?? new Map();
  const { unitName, variableId, bookletName } = source;
  cells.set(variableKey(source), {
    unitName, variableId, bookletName, value
  });
  people.set(pid, cells);
}

@Injectable()
export class CodingCoderExportService {
  private readonly logger = new Logger(CodingCoderExportService.name);

  constructor(
    @InjectRepository(ResponseEntity)
    private responseRepository: Repository<ResponseEntity>,
    @InjectRepository(CodingJob)
    private codingJobRepository: Repository<CodingJob>,
    @InjectRepository(CodingJobUnit)
    private codingJobUnitRepository: Repository<CodingJobUnit>,
    private workspaceExclusionService: WorkspaceExclusionService,
    private readonly query: CodingExportQueryService,
    private readonly formatting: CodingExportFormattingService,
    private readonly replay: CodingExportReplayService
  ) {}

  async exportCodingResultsByCoder(options: CoderExportOptions): Promise<Buffer> {
    const {
      workspaceId, outputCommentsInsteadOfCodes = false, includeReplayUrl, anonymizeCoders,
      usePseudoCoders = false, excludeAutoCoded, checkCancellation,
      jobDefinitionIds, coderTrainingIds, coderIds, outputFilePath
    } = options;
    this.logger.log(`Exporting coding results by coder for workspace ${workspaceId}`);

    this.replay.clearPageMapsCache();
    const filters = this.query.normalizeJobFilters(jobDefinitionIds, coderTrainingIds, coderIds);
    const { coderJobsMap, allCoderNames, managerCoderKeySuffix } = await this.coderJobs(workspaceId, filters, checkCancellation);
    const coderNameMapping = anonymizeCoders ?
      buildCoderNameMapping(Array.from(allCoderNames), usePseudoCoders) :
      null;
    const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId);
    const isExcluded = createExclusionMatcher(exclusions);
    let manualCodingVariableSet: Set<string> | null = null;
    if (excludeAutoCoded) {
      manualCodingVariableSet = await this.query.getManualCodingVariableSet(
        workspaceId,
        filters.jobDefinitionIds,
        filters.coderTrainingIds,
        filters.coderIds
      );
    }

    const { workbook, chunks } = createStreamingWorkbookTarget(outputFilePath);

    for (const [coderKey, jobs] of coderJobsMap) {
      if (checkCancellation) await checkCancellation();
      const isManagerSheet = coderKey.endsWith(managerCoderKeySuffix);
      const coderName = isManagerSheet ?
        coderKey.slice(0, -managerCoderKeySuffix.length) :
        coderKey.replace(/_\d+$/, '');
      const displayName = coderNameMapping?.get(coderName) || coderName;
      const worksheetName = generateUniqueWorksheetName(workbook, displayName);
      const worksheet = workbook.addWorksheet(worksheetName);

      const jobIds = jobs.map(j => j.id);
      const variableColumns = await this.columns(jobIds, exclusions, manualCodingVariableSet, isExcluded);
      if (variableColumns.length === 0) {
        await worksheet.commit();
        continue;
      }

      const baseHeaders = ['Test Person Login', 'Test Person Code', 'Test Person Group'];
      if (includeReplayUrl) baseHeaders.push('Replay URL');
      worksheet.columns = [
        ...baseHeaders.map(header => ({ header, key: header, width: header === 'Replay URL' ? 60 : 15 })),
        ...variableColumns.map(({ header, key }) => ({ header, key, width: 15 }))
      ];
      const headerRow = worksheet.getRow(1);
      headerRow.font = { bold: true };
      headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0E0E0' } };

      const personResultsRows = await this.persons(jobIds, exclusions);
      const batchSize = 100;
      for (let j = 0; j < personResultsRows.length; j += batchSize) {
        const batch = personResultsRows.slice(j, j + batchSize);
        const batchIds = batch.map(p => p.id);

        const request = {
          workspaceId, exclusions, batchIds, manualCodingVariableSet, outputCommentsInsteadOfCodes
        };
        const personDataMap = isManagerSheet ?
          await this.managerData(request, jobs, coderName) :
          await this.coderData(request, jobIds);

        for (const p of batch) {
          const pData = personDataMap.get(Number(p.id));
          if (!pData) continue;
          const row = await this.personRow(p, pData, variableColumns, options);
          if (!row) continue;
          worksheet.addRow(row).commit();
        }
      }
      await worksheet.commit();
    }

    await workbook.commit();
    return getStreamingWorkbookBuffer(chunks, outputFilePath);
  }

  private async personRow(
    p: { login: string; code: string; group?: string }, pData: PersonCells,
    variableColumns: { header: string; key: string }[], options: CoderExportOptions
  ) {
    const first = variableColumns.find(column => pData.has(column.key));
    if (!first) return null;
    const row: Record<string, unknown> = {
      'Test Person Login': p.login,
      'Test Person Code': p.code,
      'Test Person Group': p.group || ''
    };
    if (options.includeReplayUrl) {
      const { unitName, variableId, bookletName } = pData.get(first.key)!;
      await this.replay.addReplayUrl(row, options, { ...p, bookletName }, { unitName, variableId });
    }
    for (const column of variableColumns) row[column.key] = pData.get(column.key)?.value ?? '';
    return row;
  }

  private async coderJobs(
    workspaceId: number, filters: ReturnType<CodingExportQueryService['normalizeJobFilters']>,
    checkCancellation: CoderExportOptions['checkCancellation']
  ) {
    const {
      jobDefinitionIds: normalizedJobDefinitionIds,
      coderTrainingIds: normalizedCoderTrainingIds,
      coderIds: normalizedCoderIds
    } = filters;
    const hasScopedJobFilters = this.query.hasScopedJobFilters(
      normalizedJobDefinitionIds,
      normalizedCoderTrainingIds,
      normalizedCoderIds
    );
    if (checkCancellation) await checkCancellation();

    const codingJobsQuery = this.codingJobRepository.createQueryBuilder('cj')
      .leftJoin('cj.codingJobCoders', 'cjc')
      .leftJoin('cjc.user', 'user')
      .select('cj.id', 'jobId')
      .addSelect('cj.training_id', 'trainingId')
      .addSelect('user.id', 'userId')
      .addSelect('user.username', 'username')
      .where('cj.workspace_id = :workspaceId', { workspaceId })
      .orderBy('cj.id', 'ASC')
      .addOrderBy('user.id', 'ASC');

    this.query.applyJobFilters(
      codingJobsQuery,
      normalizedJobDefinitionIds,
      normalizedCoderTrainingIds,
      normalizedCoderIds
    );
    if (normalizedCoderTrainingIds.length === 0) {
      codingJobsQuery.andWhere('cj.training_id IS NULL');
    }

    const codingJobRows = await codingJobsQuery.getRawMany<CoderJobRawRow>();
    await checkCancellation?.();

    if (codingJobRows.length === 0) {
      throw new Error(this.query.getNoCodingResultsMessage(hasScopedJobFilters));
    }

    const jobsById = new Map<number, CoderExportJob>();
    const coderJobsMap = new Map<string, CoderExportJob[]>();
    const allCoderNames = new Set<string>();
    const managerCoderKeySuffix = '|||manager';

    for (const row of codingJobRows) {
      const jobId = this.formatting.toIntegerOrNull(row.jobId);
      if (!jobId) {
        continue;
      }
      const trainingId = this.formatting.toIntegerOrNull(row.trainingId);
      const job = jobsById.get(jobId) ?? {
        id: jobId,
        training_id: trainingId
      };
      jobsById.set(jobId, job);

      const userId = this.formatting.toIntegerOrNull(row.userId);
      if (!userId || !row.username) {
        continue;
      }
      if (normalizedCoderIds.length > 0 && !normalizedCoderIds.includes(userId)) {
        continue;
      }
      allCoderNames.add(row.username);
      const coderKey = `${row.username}_${userId}`;
      if (!coderJobsMap.has(coderKey)) {
        coderJobsMap.set(coderKey, []);
      }
      coderJobsMap.get(coderKey)!.push(job);
    }

    if (normalizedCoderTrainingIds.length > 0) {
      const managerUsernames = await this.query.getTrainingManagerUsernames(workspaceId, normalizedCoderTrainingIds);
      const trainingJobs = Array.from(jobsById.values()).filter(
        job => job.training_id && normalizedCoderTrainingIds.includes(job.training_id)
      );

      managerUsernames.forEach(managerUsername => {
        allCoderNames.add(managerUsername);
        const managerCoderKey = `${managerUsername}${managerCoderKeySuffix}`;
        if (!coderJobsMap.has(managerCoderKey)) {
          coderJobsMap.set(managerCoderKey, trainingJobs);
        }
      });
    }
    return { coderJobsMap, allCoderNames, managerCoderKeySuffix };
  }

  private async columns(
    jobIds: number[], exclusions: Exclusions, manualCodingVariableSet: Set<string> | null,
    isExcluded: (booklet: string, unit: string) => boolean
  ) {
    const variablePairsQuery = this.codingJobUnitRepository.createQueryBuilder('cju')
      .select('cju.unit_name', 'unitName')
      .addSelect('cju.variable_id', 'variableId')
      .addSelect('cju.booklet_name', 'bookletName')
      .where('cju.coding_job_id IN (:...jobIds)', { jobIds })
      .andWhere('cju.unit_name IS NOT NULL')
      .andWhere('cju.variable_id IS NOT NULL')
      .distinct(true);
    applyResolvedExclusionsToQuery(variablePairsQuery, exclusions, {
      unitNameExpression: 'cju.unit_name',
      bookletNameExpression: 'cju.booklet_name'
    });
    const visibleVariablePairs = (await variablePairsQuery.getRawMany<Variable>())
      .filter(item => includedVariable(item, manualCodingVariableSet) && !isExcluded(item.bookletName, item.unitName));
    const unique = new Map(visibleVariablePairs.map(item => [variableKey(item), item]));

    return Array.from(unique, ([key, item]) => ({
      unitName: item.unitName,
      variableId: item.variableId,
      key,
      header: `${item.unitName} | ${item.variableId}`
    }))
      .sort((a, b) => {
        const unitCmp = a.unitName.localeCompare(b.unitName);
        if (unitCmp !== 0) return unitCmp;
        return a.variableId.localeCompare(b.variableId);
      });
  }

  private async persons(jobIds: number[], exclusions: Exclusions) {
    const personResults = await this.responseRepository.createQueryBuilder('resp')
      .innerJoin('resp.unit', 'unit')
      .innerJoin('unit.booklet', 'booklet')
      .innerJoin('booklet.person', 'person')
      .innerJoin('coding_job_unit', 'cju', 'cju.response_id = resp.id')
      .select('person.id', 'id')
      .addSelect('MAX(person.login)', 'login')
      .addSelect('MAX(person.code)', 'code')
      .addSelect('MAX(person.group)', 'group')
      .where('cju.coding_job_id IN (:...jobIds)', { jobIds })
      .groupBy('person.id')
      .orderBy('MAX(person.login)', 'ASC')
      .addOrderBy('person.id', 'ASC');
    applyResolvedExclusionsToQuery(personResults, exclusions, {
      unitNameExpression: 'cju.unit_name',
      bookletNameExpression: 'cju.booklet_name'
    });
    return personResults.getRawMany();
  }

  private async managerData(request: CoderBatch, jobs: CoderExportJob[], coderName: string) {
    const {
      batchIds, workspaceId, exclusions, manualCodingVariableSet, outputCommentsInsteadOfCodes
    } = request;
    const personDataMap = new Map<number, PersonCells>();
    const trainingIdsForJobs = Array.from(
      new Set(
        jobs
          .map(job => job.training_id)
          .filter((trainingId): trainingId is number => !!trainingId)
      )
    );
    if (!trainingIdsForJobs.length) return personDataMap;
    const managerCases = await this.responseRepository.createQueryBuilder('resp')
      .innerJoin('resp.unit', 'unit')
      .innerJoin('unit.booklet', 'booklet')
      .leftJoin('booklet.bookletinfo', 'bookletinfo')
      .innerJoin('booklet.person', 'person')
      .innerJoin('coder_training_discussion_result', 'ctdr', 'ctdr.response_id = resp.id')
      .select('resp.variableid', 'variableId')
      .addSelect('unit.name', 'unitName')
      .addSelect('person.id', 'pId')
      .addSelect('bookletinfo.name', 'bookletName')
      .addSelect('ctdr.training_id', 'trainingId')
      .addSelect('ctdr.response_id', 'responseId')
      .where('person.id IN (:...ids)', { ids: batchIds })
      .andWhere('ctdr.workspace_id = :workspaceId', { workspaceId })
      .andWhere('ctdr.training_id IN (:...trainingIds)', { trainingIds: trainingIdsForJobs });
    applyResolvedExclusionsToQuery(managerCases, exclusions, {
      unitNameExpression: 'unit.name',
      bookletNameExpression: 'bookletinfo.name'
    });
    const managerCaseRows = await managerCases.getRawMany();

    const managerDiscussionMap = await this.query.getTrainingDiscussionResultsMap(
      workspaceId,
      trainingIdsForJobs,
      Array.from(new Set(
        managerCaseRows
          .map(item => parseInt(item.responseId, 10))
          .filter(responseId => !Number.isNaN(responseId))
      ))
    );

    for (const managerCase of managerCaseRows) {
      const trainingId = parseInt(managerCase.trainingId, 10);
      const responseId = parseInt(managerCase.responseId, 10);
      if (Number.isNaN(trainingId) || Number.isNaN(responseId)) continue;

      const discussion = managerDiscussionMap.get(`${trainingId}|${responseId}`);
      if (!discussion?.managerUsername || discussion.managerUsername !== coderName) continue;

      if (!includedVariable(managerCase, manualCodingVariableSet)) continue;
      setCell(personDataMap, managerCase, outputCommentsInsteadOfCodes ?
        discussion.notes || '' : mapCodeForExport(discussion.code) ?? '');
    }
    return personDataMap;
  }

  private async coderData(request: CoderBatch, jobIds: number[]) {
    const {
      batchIds, workspaceId, exclusions, manualCodingVariableSet, outputCommentsInsteadOfCodes
    } = request;
    const personDataMap = new Map<number, PersonCells>();
    const responses = await this.responseRepository.createQueryBuilder('resp')
      .innerJoin('resp.unit', 'unit')
      .innerJoin('unit.booklet', 'booklet')
      .leftJoin('booklet.bookletinfo', 'bookletinfo')
      .innerJoin('booklet.person', 'person')
      .innerJoin('coding_job_unit', 'cju', 'cju.response_id = resp.id')
      .innerJoin('cju.coding_job', 'cj')
      .select('resp.variableid', 'variableId')
      .addSelect('unit.name', 'unitName')
      .addSelect('cju.code', 'cju_code')
      .addSelect('resp.code_v1', 'code_v1')
      .addSelect('resp.code_v2', 'code_v2')
      .addSelect('resp.code_v3', 'code_v3')
      .addSelect('resp.autocoder_invalidated_version', 'autocoder_invalidated_version')
      .addSelect('cju.notes', 'notes')
      .addSelect('person.id', 'pId')
      .addSelect('bookletinfo.name', 'bookletName')
      .addSelect('cj.missings_profile_id', 'missingsProfileId')
      .where('person.id IN (:...ids)', { ids: batchIds })
      .andWhere('cju.coding_job_id IN (:...jobIds)', { jobIds });
    applyResolvedExclusionsToQuery(responses, exclusions, {
      unitNameExpression: 'unit.name',
      bookletNameExpression: 'bookletinfo.name'
    });
    const responseRows = await responses.getRawMany();

    for (const resp of responseRows) {
      if (!includedVariable(resp, manualCodingVariableSet)) continue;
      if (outputCommentsInsteadOfCodes) {
        setCell(personDataMap, resp, resp.notes || '');
        continue;
      }
      const rawCode = getCurrentManualCoding(resp, {
        code: resp.cju_code
      }).code;
      const mapped = await this.formatting.mapCodeAndScoreForExport(
        workspaceId,
        rawCode !== null && rawCode !== undefined ? parseInt(rawCode, 10) : null,
        null,
        this.formatting.toIntegerOrNull(resp.missingsProfileId)
      );

      setCell(personDataMap, resp, mapped.code ?? '');
    }
    return personDataMap;
  }
}
