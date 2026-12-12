import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, SelectQueryBuilder } from 'typeorm';
import * as fs from 'fs';
import type { FileHandle } from 'fs/promises';
import { getErrorMessage, getErrorStack, toError } from '../../../utils/error.util';
import { EXCLUDED_STATUSES } from '../../utils/response-status-converter';
import { buildCoderNameMapping } from '../../../utils/coding-utils';
import { CodingJob } from '../../entities/coding-job.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { DetailedCsvWriter } from './detailed-csv-writer';
import { DetailedCodingResultRawRow, DetailedCodingResultsExportOptions } from './coding-export.types';
import { yieldToEventLoop, isExportCancellationError } from './coding-export.util';
import { CodingExportQueryService } from './coding-export-query.service';
import { CodingExportFormattingService } from './coding-export-formatting.service';
import { CodingExportReplayService } from './coding-export-replay.service';

type Filters = ReturnType<CodingExportQueryService['normalizeJobFilters']>;
const BATCH_SIZE = 500;

@Injectable()
export class CodingDetailedExportService {
  private readonly logger = new Logger(CodingDetailedExportService.name);

  constructor(
    @InjectRepository(CodingJob)
    private codingJobRepository: Repository<CodingJob>,
    @InjectRepository(CodingJobUnit)
    private codingJobUnitRepository: Repository<CodingJobUnit>,
    private readonly query: CodingExportQueryService,
    private readonly formatting: CodingExportFormattingService,
    private readonly replay: CodingExportReplayService
  ) {}

  async exportCodingResultsDetailed(options: DetailedCodingResultsExportOptions, outputFilePath?: string): Promise<Buffer> {
    const { workspaceId, checkCancellation } = options;
    this.replay.clearPageMapsCache();
    const filters = this.query.normalizeJobFilters(options.jobDefinitionIds, options.coderTrainingIds, options.coderIds);
    const scoped = this.query.hasScopedJobFilters(filters.jobDefinitionIds, filters.coderTrainingIds, filters.coderIds);
    await checkCancellation?.();
    let outputFile: FileHandle | undefined;
    try {
      const manualVariables = options.excludeAutoCoded ? await this.query.getManualCodingVariableSet(
        workspaceId, filters.jobDefinitionIds, filters.coderTrainingIds, filters.coderIds
      ) : null;
      const writer = new DetailedCsvWriter(
        options, this.formatting, this.replay, await this.query.getExclusionChecker(workspaceId), manualVariables, await this.coderNames(options, filters)
      );
      const total = await this.countUnits(workspaceId, filters);
      const chunks: Buffer[] = [];
      if (outputFilePath) outputFile = await fs.promises.open(outputFilePath, 'wx', 0o600);
      const write = async (csv: string) => {
        if (outputFile) await outputFile.writeFile(csv, 'utf-8');
        else chunks.push(Buffer.from(csv, 'utf-8'));
      };
      await write(writer.header());
      if (!total && scoped) throw new Error(this.query.getNoCodingResultsMessage(true));

      for (let offset = 0; offset < total; offset += BATCH_SIZE) {
        await checkCancellation?.();
        const batchIds = await this.unitIds(workspaceId, filters, offset);
        if (!batchIds.length) break;
        const batch = await this.units(options, filters, batchIds);
        await checkCancellation?.();
        if (filters.coderTrainingIds.length) await this.loadDiscussions(writer, options, batch);
        await write(await writer.batch(batch));
        await checkCancellation?.();
        await yieldToEventLoop();
      }
      const last = await writer.finishCase();
      if (last) await write(last);
      if (!writer.hasRows && scoped) throw new Error(this.query.getNoCodingResultsMessage(true));
      await checkCancellation?.();
      return outputFilePath ? Buffer.alloc(0) : Buffer.concat(chunks);
    } catch (error) {
      if (isExportCancellationError(toError(error))) {
        throw error;
      }
      this.logger.error(`Error exporting detailed coding results: ${getErrorMessage(error)}`, getErrorStack(error));
      throw new Error(`Could not export detailed coding results: ${getErrorMessage(error)}`);
    } finally {
      await outputFile?.close();
    }
  }

  private async coderNames(options: DetailedCodingResultsExportOptions, filters: Filters) {
    if (!options.anonymizeCoders || options.usePseudoCoders) return null;
    const { workspaceId } = options;
    const codersQuery = this.codingJobRepository.createQueryBuilder('cj')
      .innerJoin('cj.codingJobCoders', 'cjc')
      .innerJoin('cjc.user', 'user')
      .select('user.username', 'username')
      .where('cj.workspace_id = :workspaceId', { workspaceId });
    this.query.applyJobFilters(codersQuery, filters.jobDefinitionIds, filters.coderTrainingIds, filters.coderIds);
    const coders = await codersQuery.groupBy('user.username').getRawMany();
    return buildCoderNameMapping(coders.map(c => c.username), false);
  }

  private filterUnits(query: SelectQueryBuilder<CodingJobUnit>, filters: Filters, alias = 'resp'): void {
    this.query.applyJobFilters(query, filters.jobDefinitionIds, filters.coderTrainingIds, filters.coderIds, 'cju');
    if (!filters.coderTrainingIds.length) query.andWhere('cj.training_id IS NULL');
    query.andWhere(
      `(${alias}.status_v1 IS NULL OR ${alias}.status_v1 NOT IN (:...excludedStatuses))`,
      { excludedStatuses: EXCLUDED_STATUSES }
    );
  }

  private orderUnits(query: SelectQueryBuilder<CodingJobUnit>, filters: Filters): void {
    if (filters.coderTrainingIds.length) {
      query.orderBy('cj.training_id', 'ASC')
        .addOrderBy('cju.response_id', 'ASC')
        .addOrderBy('cju.variable_id', 'ASC')
        .addOrderBy('cju.updated_at', 'ASC');
    } else {
      query.orderBy('cju.created_at', 'ASC');
    }
    query.addOrderBy('cju.id', 'ASC');
  }

  private countUnits(workspaceId: number, filters: Filters) {
    const totalCountQuery = this.codingJobUnitRepository.createQueryBuilder('cju')
      .innerJoin('cju.coding_job', 'cj')
      .leftJoin('cju.response', 'countResp')
      .where('cj.workspace_id = :workspaceId', { workspaceId });
    this.filterUnits(totalCountQuery, filters, 'countResp');
    return totalCountQuery.getCount();
  }

  private async unitIds(workspaceId: number, filters: Filters, offset: number) {
    const unitIdsBatchQuery = this.codingJobUnitRepository.createQueryBuilder('cju')
      .innerJoin('cju.coding_job', 'cj')
      .select('cju.id', 'id')
      .leftJoin('cju.response', 'resp')
      .where('cj.workspace_id = :workspaceId', { workspaceId });
    this.orderUnits(unitIdsBatchQuery, filters);
    unitIdsBatchQuery.offset(offset).limit(BATCH_SIZE);
    this.filterUnits(unitIdsBatchQuery, filters);
    const unitIdRows = await unitIdsBatchQuery.getRawMany<{ id: number | string }>();
    const batchIds = unitIdRows
      .map(row => this.formatting.toIntegerOrNull(row.id))
      .filter((id): id is number => id !== null);
    return batchIds;
  }

  private units(options: DetailedCodingResultsExportOptions, filters: Filters, batchIds: number[]) {
    const { workspaceId, includeResponseValues } = options;
    const unitsBatchQuery = this.codingJobUnitRepository.createQueryBuilder('cju')
      .innerJoin('cju.coding_job', 'cj')
      .leftJoin('cj.codingJobCoders', 'cjc')
      .leftJoin('cjc.user', 'user')
      .leftJoin('cju.response', 'resp')
      .leftJoin('resp.unit', 'unit')
      .leftJoin('unit.booklet', 'booklet')
      .leftJoin('booklet.person', 'person')
      .leftJoin('booklet.bookletinfo', 'bookletinfo') // bookletinfo is used for replay URL
      .select('cju.id', 'id')
      .addSelect('cju.created_at', 'createdAt')
      .addSelect('cj.training_id', 'trainingId')
      .addSelect('cj.missings_profile_id', 'missingsProfileId')
      .addSelect('cju.response_id', 'responseId')
      .addSelect('cju.unit_name', 'unitName')
      .addSelect('unit.name', 'responseUnitName')
      .addSelect('cju.variable_id', 'variableId')
      .addSelect('cju.code', 'code')
      .addSelect('cju.notes', 'notes')
      .addSelect('cju.coding_issue_option', 'codingIssueOption')
      .addSelect('cju.updated_at', 'updatedAt')
      .addSelect('user.username', 'coderName')
      .addSelect('resp.status_v1', 'statusV1')
      .addSelect('bookletinfo.name', 'bookletName')
      .addSelect('person.login', 'personLogin')
      .addSelect('person.code', 'personCode')
      .addSelect('person.group', 'personGroup')
      .addSelect(includeResponseValues ? 'resp.value' : "''", 'responseValue')
      .where('cj.workspace_id = :workspaceId', { workspaceId })
      .andWhere('cju.id IN (:...batchIds)', { batchIds });
    this.orderUnits(unitsBatchQuery, filters);
    unitsBatchQuery.addOrderBy('cjc.id', 'ASC');
    this.filterUnits(unitsBatchQuery, filters);
    return unitsBatchQuery.getRawMany<DetailedCodingResultRawRow>();
  }

  private async loadDiscussions(
    writer: DetailedCsvWriter, options: DetailedCodingResultsExportOptions, unitsBatch: DetailedCodingResultRawRow[]
  ) {
    const { workspaceId, checkCancellation } = options;
    const trainingIdSet = new Set<number>();
    const responseIdSet = new Set<number>();
    for (const unit of unitsBatch) {
      const tId = this.formatting.toIntegerOrNull(unit.trainingId);
      const responseId = this.formatting.toIntegerOrNull(unit.responseId);
      if (tId) trainingIdSet.add(tId);
      if (responseId) responseIdSet.add(responseId);
    }

    if (trainingIdSet.size > 0 && responseIdSet.size > 0) {
      const batchDiscussionResultMap = await this.query.getTrainingDiscussionResultsMap(
        workspaceId,
        Array.from(trainingIdSet),
        Array.from(responseIdSet)
      );
      batchDiscussionResultMap.forEach((discussion, key) => {
        writer.addDiscussion(key, discussion);
      });
      await checkCancellation?.();
    }
  }
}
