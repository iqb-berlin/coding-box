import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  getCurrentManualCoding, buildCoderNameMapping, mapCodeForExport
} from '../../../utils/coding-utils';
import { generateUniqueWorksheetName } from '../../../utils/excel-utils';
import { ResponseEntity } from '../../entities/response.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { applyResolvedExclusionsToQuery, WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { VariableExportOptions, ByVariableExportEstimate, TrainingDiscussionExportResult } from './coding-export.types';
import { createStreamingWorkbookTarget, getStreamingWorkbookBuffer, getByVariableWorksheetLimit } from './coding-export.util';
import { CodingExportQueryService } from './coding-export-query.service';
import { CodingExportFormattingService } from './coding-export-formatting.service';
import { CodingExportReplayService } from './coding-export-replay.service';

import { COMMENTS_HEADER, MODAL_HEADERS, writeModalColumns } from './aggregated-modal-columns';

const DOUBLE_CODED_HEADER = 'Doppelkodierung';

interface VariableSelection {
  workspaceId: number;
  unitName: string;
  variableId: string;
  filters: ReturnType<CodingExportQueryService['normalizeJobFilters']>;
  exclusions: Awaited<ReturnType<WorkspaceExclusionService['resolveExclusionsForQueries']>>;
}

interface VariablePerson {
  login: string;
  code: string;
  group: string;
  bookletName: string;
  codings: Record<string, { code: number | null; notes: string | null; codingIssueOption: number | null }>;
}

@Injectable()
export class CodingVariableExportService {
  private readonly logger = new Logger(CodingVariableExportService.name);

  constructor(
    @InjectRepository(ResponseEntity)
    private responseRepository: Repository<ResponseEntity>,
    @InjectRepository(CodingJobUnit)
    private codingJobUnitRepository: Repository<CodingJobUnit>,
    private workspaceExclusionService: WorkspaceExclusionService,
    private readonly query: CodingExportQueryService,
    private readonly formatting: CodingExportFormattingService,
    private readonly replay: CodingExportReplayService
  ) {}

  async estimateCodingResultsByVariableExport(
    workspaceId: number,
    exportType: 'by-variable' | 'by-variable-compact' = 'by-variable',
    excludeAutoCoded = false,
    jobDefinitionIds?: number[],
    coderTrainingIds?: number[],
    coderIds?: number[]
  ): Promise<ByVariableExportEstimate> {
    const {
      jobDefinitionIds: normalizedJobDefinitionIds,
      coderTrainingIds: normalizedCoderTrainingIds,
      coderIds: normalizedCoderIds
    } = this.query.normalizeJobFilters(
      jobDefinitionIds,
      coderTrainingIds,
      coderIds
    );
    const combinations = await this.query.getByVariableCombinations(
      workspaceId,
      excludeAutoCoded,
      normalizedJobDefinitionIds,
      normalizedCoderTrainingIds,
      normalizedCoderIds
    );
    const worksheetLimit = getByVariableWorksheetLimit();

    return {
      exportType,
      unitVariableCount: combinations.length,
      worksheetLimit: exportType === 'by-variable' ? worksheetLimit : null,
      exceedsWorksheetLimit: exportType === 'by-variable' && combinations.length > worksheetLimit
    };
  }

  async exportCodingResultsByVariable(options: VariableExportOptions): Promise<Buffer> {
    const {
      workspaceId, includeModalValue, includeDoubleCoded, includeComments,
      includeReplayUrl, anonymizeCoders,
      usePseudoCoders = false, excludeAutoCoded = false, checkCancellation,
      jobDefinitionIds, coderTrainingIds, coderIds, outputFilePath
    } = options;
    this.logger.log(`Exporting coding results by variable for workspace ${workspaceId}`);

    this.replay.clearPageMapsCache();
    const filters = this.query.normalizeJobFilters(jobDefinitionIds, coderTrainingIds, coderIds);
    const {
      jobDefinitionIds: normalizedJobDefinitionIds,
      coderTrainingIds: normalizedCoderTrainingIds,
      coderIds: normalizedCoderIds
    } = filters;
    const MAX_WORKSHEETS = getByVariableWorksheetLimit();

    const BATCH_SIZE = 100;

    const hasScopedJobFilters = !!(
      normalizedJobDefinitionIds.length ||
      normalizedCoderTrainingIds.length ||
      normalizedCoderIds.length
    );

    if (checkCancellation) await checkCancellation();

    const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId);
    const filteredCombinations = await this.query.getByVariableCombinations(
      workspaceId,
      excludeAutoCoded,
      normalizedJobDefinitionIds,
      normalizedCoderTrainingIds,
      normalizedCoderIds
    );

    if (filteredCombinations.length === 0) {
      throw new Error(
        hasScopedJobFilters ?
          'Keine Antworten für den gewählten Job-/Training-/Kodierer-Filter in diesem Export gefunden' :
          'Keine Antworten für den angeforderten Export gefunden'
      );
    }

    if (filteredCombinations.length > MAX_WORKSHEETS) {
      throw new Error(
        `Der Export enthaelt ${filteredCombinations.length} Unit-Variable-Kombinationen ` +
        `und ueberschreitet das konfigurierte Limit von ${MAX_WORKSHEETS} Tabellenblaettern. ` +
        'Bitte die Auswahl einschraenken oder den kompakten Nach-Variable-Export verwenden.'
      );
    }

    const { workbook, chunks } = createStreamingWorkbookTarget(outputFilePath);

    for (const { unitName, variableId } of filteredCombinations) {
      if (checkCancellation) await checkCancellation();
      const worksheetName = generateUniqueWorksheetName(workbook, `${unitName}_${variableId}`);
      const worksheet = workbook.addWorksheet(worksheetName);

      const selection = {
        workspaceId, unitName, variableId, filters, exclusions
      };
      const pIds = await this.persons(selection);
      if (pIds.length === 0) {
        await worksheet.commit();
        continue;
      }

      const { coderNames, discussionResultMap } = await this.coders(selection, pIds);
      const coderMapping = anonymizeCoders ? buildCoderNameMapping(coderNames, usePseudoCoders) : null;
      const displayCoders = coderNames.map(c => coderMapping?.get(c) || c);

      const baseHeaders = ['Test Person Login', 'Test Person Code', 'Test Person Group'];
      if (includeReplayUrl) baseHeaders.push('Replay URL');
      baseHeaders.push(...displayCoders);
      if (includeModalValue) {
        baseHeaders.push(...MODAL_HEADERS);
      }
      if (includeDoubleCoded) baseHeaders.push(DOUBLE_CODED_HEADER);
      if (includeComments) baseHeaders.push(...displayCoders.map(c => `${COMMENTS_HEADER} (${c})`));

      worksheet.columns = baseHeaders.map(h => ({ header: h, key: h, width: h === 'Replay URL' ? 60 : 15 }));
      worksheet.getRow(1).font = { bold: true };
      worksheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0E0E0' } };

      for (let i = 0; i < pIds.length; i += BATCH_SIZE) {
        const batchIds = pIds.slice(i, i + BATCH_SIZE);
        const persons = await this.batch(selection, batchIds, discussionResultMap);
        for (const p of persons.values()) {
          const row = await this.personRow(selection, p, coderNames, coderMapping, options);
          worksheet.addRow(row).commit();
        }
      }
      await worksheet.commit();
    }

    await workbook.commit();
    return getStreamingWorkbookBuffer(chunks, outputFilePath);
  }

  private async persons({
    workspaceId, unitName, variableId, exclusions
  }: VariableSelection) {
    const personIdsQuery = this.responseRepository.createQueryBuilder('resp')
      .innerJoin('resp.unit', 'unit')
      .innerJoin('unit.booklet', 'booklet')
      .innerJoin('booklet.bookletinfo', 'bookletinfo')
      .innerJoin('booklet.person', 'person')
      .select('person.id', 'pId')
      .where('unit.name = :unitName', { unitName })
      .andWhere('resp.variableid = :variableId', { variableId })
      .andWhere('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('person.consider = :consider', { consider: true })
      .groupBy('person.id');
    applyResolvedExclusionsToQuery(personIdsQuery, exclusions, {
      unitAlias: 'unit',
      bookletInfoAlias: 'bookletinfo',
      parameterPrefix: 'variableExportPersons'
    });
    const personIdsRaw = await personIdsQuery.getRawMany();

    return personIdsRaw.map(r => r.pId as number);
  }

  private async coders(selection: VariableSelection, pIds: number[]) {
    const {
      workspaceId, unitName, variableId, filters, exclusions
    } = selection;
    const {
      jobDefinitionIds: normalizedJobDefinitionIds,
      coderTrainingIds: normalizedCoderTrainingIds,
      coderIds: normalizedCoderIds
    } = filters;
    const coderQueryBuilder = this.codingJobUnitRepository.createQueryBuilder('cju')
      .innerJoin('cju.coding_job', 'cj')
      .innerJoin('cj.codingJobCoders', 'cjc')
      .innerJoin('cjc.user', 'user')
      .select('user.username', 'username')
      .where('cju.unit_name = :unitName', { unitName })
      .andWhere('cju.variable_id = :variableId', { variableId })
      .andWhere('cj.workspace_id = :workspaceId', { workspaceId });

    this.query.applyJobFilters(
      coderQueryBuilder,
      normalizedJobDefinitionIds,
      normalizedCoderTrainingIds,
      normalizedCoderIds,
      'cju'
    );
    if (normalizedCoderTrainingIds.length === 0) {
      coderQueryBuilder.andWhere('cj.training_id IS NULL');
    }

    const coderQuery = await coderQueryBuilder
      .groupBy('user.username')
      .getRawMany();

    const coderNames: string[] = coderQuery.map(c => c.username).sort();
    let discussionResultMap = new Map<string, TrainingDiscussionExportResult>();
    if (normalizedCoderTrainingIds.length > 0) {
      const managerCasesQuery = this.responseRepository.createQueryBuilder('resp')
        .innerJoin('resp.unit', 'unit')
        .innerJoin('unit.booklet', 'booklet')
        .innerJoin('booklet.bookletinfo', 'bookletinfo')
        .innerJoin('booklet.person', 'person')
        .innerJoin('coder_training_discussion_result', 'ctdr', 'ctdr.response_id = resp.id')
        .select('ctdr.training_id', 'trainingId')
        .addSelect('ctdr.response_id', 'responseId')
        .where('person.id IN (:...pIds)', { pIds })
        .andWhere('unit.name = :unitName', { unitName })
        .andWhere('resp.variableid = :variableId', { variableId })
        .andWhere('person.workspace_id = :workspaceId', { workspaceId })
        .andWhere('person.consider = :consider', { consider: true })
        .andWhere('ctdr.workspace_id = :workspaceId', { workspaceId })
        .andWhere('ctdr.training_id IN (:...coderTrainingIds)', { coderTrainingIds: normalizedCoderTrainingIds });
      applyResolvedExclusionsToQuery(managerCasesQuery, exclusions, {
        unitAlias: 'unit',
        bookletInfoAlias: 'bookletinfo',
        parameterPrefix: 'variableExportManagerCases'
      });
      const managerCases = await managerCasesQuery.getRawMany();

      discussionResultMap = await this.query.getTrainingDiscussionResultsMap(
        workspaceId,
        normalizedCoderTrainingIds,
        Array.from(new Set(
          managerCases
            .map(item => parseInt(item.responseId, 10))
            .filter(responseId => !Number.isNaN(responseId))
        ))
      );

      managerCases.forEach(item => {
        const caseKey = `${parseInt(item.trainingId, 10)}|${parseInt(item.responseId, 10)}`;
        const discussion = discussionResultMap.get(caseKey);
        if (discussion?.managerUsername && !coderNames.includes(discussion.managerUsername)) {
          coderNames.push(discussion.managerUsername);
        }
      });
      coderNames.sort();
    }
    return { coderNames, discussionResultMap };
  }

  private async batch(
    selection: VariableSelection, batchIds: number[], discussionResultMap: Map<string, TrainingDiscussionExportResult>
  ) {
    const {
      workspaceId, unitName, variableId, filters, exclusions
    } = selection;
    const {
      jobDefinitionIds: normalizedJobDefinitionIds,
      coderTrainingIds: normalizedCoderTrainingIds,
      coderIds: normalizedCoderIds
    } = filters;
    const dataQueryBuilder = this.responseRepository.createQueryBuilder('resp')
      .innerJoin('resp.unit', 'unit')
      .innerJoin('unit.booklet', 'booklet')
      .innerJoin('booklet.person', 'person')
      .leftJoin('booklet.bookletinfo', 'bookletinfo')
      .innerJoin('coding_job_unit', 'cju', 'cju.response_id = resp.id')
      .innerJoin('cju.coding_job', 'cj')
      .leftJoin('cj.codingJobCoders', 'cjc')
      .leftJoin('cjc.user', 'user')
      .select('person.login', 'login')
      .addSelect('person.code', 'code')
      .addSelect('person.group', 'group')
      .addSelect('bookletinfo.name', 'bookletName')
      .addSelect('cju.code', 'cju_code')
      .addSelect('cju.coding_issue_option', 'coding_issue_option')
      .addSelect('resp.code_v1', 'code_v1')
      .addSelect('resp.code_v2', 'code_v2')
      .addSelect('resp.code_v3', 'code_v3')
      .addSelect('resp.autocoder_invalidated_version', 'autocoder_invalidated_version')
      .addSelect('user.username', 'username')
      .addSelect('cju.notes', 'notes')
      .addSelect('person.id', 'pId')
      .addSelect('cj.training_id', 'trainingId')
      .addSelect('cj.missings_profile_id', 'missingsProfileId')
      .addSelect('cju.response_id', 'responseId')
      .where('person.id IN (:...batchIds)', { batchIds })
      .andWhere('unit.name = :unitName', { unitName })
      .andWhere('resp.variableid = :variableId', { variableId })
      .andWhere('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('person.consider = :consider', { consider: true })
      .andWhere('cj.workspace_id = :workspaceId', { workspaceId });
    applyResolvedExclusionsToQuery(dataQueryBuilder, exclusions, {
      unitAlias: 'unit',
      bookletInfoAlias: 'bookletinfo'
    });

    this.query.applyJobFilters(
      dataQueryBuilder,
      normalizedJobDefinitionIds,
      normalizedCoderTrainingIds,
      normalizedCoderIds,
      'cju'
    );
    if (normalizedCoderTrainingIds.length === 0) {
      dataQueryBuilder.andWhere('cj.training_id IS NULL');
    }

    const dataQuery = await dataQueryBuilder.getRawMany();

    const personGroup = new Map<number, VariablePerson>();
    for (const d of dataQuery) {
      const pid = parseInt(d.pId, 10);
      if (!personGroup.has(pid)) {
        personGroup.set(pid, {
          login: d.login, code: d.code, group: d.group, bookletName: d.bookletName, codings: {}
        });
      }
      const p = personGroup.get(pid)!;
      if (d.username) {
        const rawCode = getCurrentManualCoding(d, {
          code: d.cju_code
        }).code;
        const mapped = await this.formatting.mapCodeAndScoreForExport(
          workspaceId,
          rawCode !== null && rawCode !== undefined ? parseInt(rawCode, 10) : null,
          null,
          this.formatting.toIntegerOrNull(d.missingsProfileId)
        );
        p.codings[d.username] = {
          code: mapped.code,
          notes: d.notes,
          codingIssueOption: d.coding_issue_option !== null && d.coding_issue_option !== undefined ?
            parseInt(d.coding_issue_option, 10) :
            null
        };
      }

      if (!normalizedCoderTrainingIds.length) continue;
      const trainingId = parseInt(d.trainingId, 10);
      const responseId = parseInt(d.responseId, 10);
      if (Number.isNaN(trainingId) || Number.isNaN(responseId)) continue;
      const discussion = discussionResultMap.get(`${trainingId}|${responseId}`);
      if (discussion?.managerUsername && !p.codings[discussion.managerUsername]) {
        p.codings[discussion.managerUsername] = {
          code: mapCodeForExport(discussion.code),
          notes: discussion.notes,
          codingIssueOption: null
        };
      }
    }
    return personGroup;
  }

  private async personRow(
    { unitName, variableId }: VariableSelection, p: VariablePerson, coderNames: string[],
    coderMapping: Map<string, string> | null, options: VariableExportOptions
  ) {
    const {
      includeModalValue, includeDoubleCoded, includeComments, outputCommentsInsteadOfCodes
    } = options;
    const row: Record<string, unknown> = {
      'Test Person Login': p.login,
      'Test Person Code': p.code,
      'Test Person Group': p.group || ''
    };

    if (options.includeReplayUrl) await this.replay.addReplayUrl(row, options, p, { unitName, variableId });

    const codes: number[] = [];
    for (const cName of coderNames) {
      const data = p.codings[cName] ?? { code: null, notes: null, codingIssueOption: null };
      const displayName = coderMapping?.get(cName) || cName;
      row[displayName] = outputCommentsInsteadOfCodes ?
        data.notes || '' : this.formatting.formatCodeWithIssueSuffix(data.code, data.codingIssueOption);
      if (data.code !== null) codes.push(data.code);
      if (includeComments) row[`${COMMENTS_HEADER} (${displayName})`] = data.notes || '';
    }

    if (includeModalValue) writeModalColumns(row, codes, code => code);
    if (includeDoubleCoded) {
      row[DOUBLE_CODED_HEADER] = codes.length > 1 ? 'Ja' : 'Nein';
    }

    return row;
  }
}
