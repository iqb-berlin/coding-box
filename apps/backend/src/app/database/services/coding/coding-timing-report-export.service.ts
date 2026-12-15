import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { getErrorMessage, getErrorStack, toError } from '../../../utils/error.util';
import { buildCoderNameMapping } from '../../../utils/coding-utils';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { applyResolvedExclusionsToQuery, WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { toManualCodingVariablePairKey } from '../../utils/manual-coding-candidate.util';
import { ScopedCodingExportOptions, CodingTimesRawRow } from './coding-export.types';
import {
  createStreamingWorkbookTarget, getStreamingWorkbookBuffer, yieldToEventLoop, isExportCancellationError, calculateAverageCodingTime
} from './coding-export.util';
import { CodingExportQueryService } from './coding-export-query.service';

interface TimingGroup {
  unitName: string;
  variableId: string;
  timestamps: Map<string, Date[]>;
}

@Injectable()
export class CodingTimingReportExportService {
  private readonly logger = new Logger(CodingTimingReportExportService.name);

  constructor(
    @InjectRepository(CodingJobUnit)
    private codingJobUnitRepository: Repository<CodingJobUnit>,
    private workspaceExclusionService: WorkspaceExclusionService,
    private readonly query: CodingExportQueryService
  ) {}

  async exportCodingTimesReport({
    workspaceId, anonymizeCoders = false, usePseudoCoders = false, excludeAutoCoded = false,
    checkCancellation, jobDefinitionIds, coderTrainingIds, coderIds, outputFilePath
  }: ScopedCodingExportOptions): Promise<Buffer> {
    this.logger.log(`Exporting coding times report for workspace ${workspaceId}`);
    const filters = this.query.normalizeJobFilters(jobDefinitionIds, coderTrainingIds, coderIds);
    const hasScopedJobFilters = this.query.hasScopedJobFilters(filters.jobDefinitionIds, filters.coderTrainingIds, filters.coderIds);
    await checkCancellation?.();
    const manual = excludeAutoCoded ?
      await this.query.getManualCodingVariableSet(workspaceId, filters.jobDefinitionIds, filters.coderTrainingIds, filters.coderIds) : null;

    try {
      const groups = new Map<string, TimingGroup>();
      const allCoderNames = new Set<string>();
      let totalRowsRead = 0;
      for await (const rows of this.pages(workspaceId, filters, checkCancellation)) {
        totalRowsRead += rows.length;
        await this.collect(rows, groups, allCoderNames, manual, checkCancellation);
      }
      this.logger.log(`Found ${totalRowsRead} coded coding-times rows for workspace ${workspaceId} after database-side exclusion filtering`);
      if (!groups.size && hasScopedJobFilters) throw new Error(this.query.getNoCodingResultsMessage(true));
      const coderNameMapping = anonymizeCoders ? buildCoderNameMapping(Array.from(allCoderNames), usePseudoCoders) : null;
      const coderList = Array.from(allCoderNames).sort();
      const displayCoderList = coderNameMapping ?
        coderList.map(coder => coderNameMapping.get(coder) || coder) :
        coderList;

      const { workbook, chunks } = createStreamingWorkbookTarget(outputFilePath);
      const worksheet = workbook.addWorksheet('Kodierzeiten-Bericht');

      worksheet.columns = [
        { header: 'Unit', key: 'unit', width: 20 },
        { header: 'Variable', key: 'variable', width: 20 },
        ...displayCoderList.map((displayCoder, index) => ({ header: displayCoder, key: `coder_${index}`, width: 15 })),
        { header: 'Gesamt', key: 'gesamt', width: 15 }
      ];

      worksheet.getRow(1).font = { bold: true };
      worksheet.getRow(1).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFE0E0E0' }
      };
      worksheet.getColumn('unit').font = { bold: true };
      worksheet.getColumn('variable').font = { bold: true };

      const sortedVariableUnitKeys = Array.from(groups.keys()).sort();

      for (let rowIndex = 0; rowIndex < sortedVariableUnitKeys.length; rowIndex += 1) {
        if (rowIndex > 0 && rowIndex % 250 === 0) {
          await checkCancellation?.();
          await yieldToEventLoop();
        }

        const group = groups.get(sortedVariableUnitKeys[rowIndex])!;
        worksheet.addRow(this.timingRow(group, coderList)).commit();
      }

      this.logger.log(`Generated coding times pivot table with ${sortedVariableUnitKeys.length} variable-unit combinations and ${coderList.length} coders`);

      await checkCancellation?.();
      await worksheet.commit();
      await checkCancellation?.();
      await workbook.commit();
      await checkCancellation?.();
      return getStreamingWorkbookBuffer(chunks, outputFilePath);
    } catch (error) {
      if (isExportCancellationError(toError(error))) {
        throw error;
      }
      this.logger.error(`Error exporting coding times report: ${getErrorMessage(error)}`, getErrorStack(error));
      throw new Error(`Could not export coding times report: ${getErrorMessage(error)}`);
    }
  }

  private async* pages(
    workspaceId: number, filters: ReturnType<CodingExportQueryService['normalizeJobFilters']>,
    checkCancellation: ScopedCodingExportOptions['checkCancellation']
  ) {
    const { jobDefinitionIds, coderTrainingIds, coderIds } = filters;
    const codingTimesBatchSize = 2000;
    let lastUpdatedAt: Date | string | null = null;
    let lastId: number | string | null = null;
    const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId);
    for (;;) {
      await checkCancellation?.();

      const codingTimesQuery = this.codingJobUnitRepository.createQueryBuilder('cju')
        .select('cju.id', 'id')
        .addSelect('cju.variable_id', 'variableId')
        .addSelect('cju.updated_at', 'updatedAt')
        .addSelect('cju.unit_name', 'unitName')
        .addSelect('cju.booklet_name', 'bookletName')
        .addSelect('cjc.id', 'coderAssignmentId')
        .addSelect('user.username', 'coderName')
        .innerJoin('cju.coding_job', 'cj')
        .leftJoin('cj.codingJobCoders', 'cjc')
        .leftJoin('cjc.user', 'user')
        .where('cj.workspace_id = :workspaceId', { workspaceId })
        .andWhere('cju.code IS NOT NULL')
        .andWhere('cju.updated_at IS NOT NULL');

      applyResolvedExclusionsToQuery(codingTimesQuery, exclusions, {
        unitNameExpression: 'cju.unit_name',
        bookletNameExpression: 'cju.booklet_name'
      });

      this.query.applyJobFilters(
        codingTimesQuery,
        jobDefinitionIds,
        coderTrainingIds,
        coderIds,
        'cju'
      );
      if (coderTrainingIds.length === 0) {
        codingTimesQuery.andWhere('cj.training_id IS NULL');
      }
      if (lastUpdatedAt !== null && lastId !== null) {
        codingTimesQuery.andWhere(
          '(cju.updated_at > :lastUpdatedAt OR (cju.updated_at = :lastUpdatedAt AND cju.id > :lastId))',
          { lastUpdatedAt, lastId }
        );
      }

      const rows = await codingTimesQuery
        .orderBy('cju.updated_at', 'ASC')
        .addOrderBy('cju.id', 'ASC')
        .limit(codingTimesBatchSize)
        .getRawMany<CodingTimesRawRow>();

      await checkCancellation?.();

      if (!rows.length) return;
      yield rows;
      if (rows.length < codingTimesBatchSize) return;
      const lastRow = rows[rows.length - 1];
      lastUpdatedAt = lastRow.updatedAt;
      lastId = lastRow.id;
      await yieldToEventLoop();
    }
  }

  private async collect(
    rows: CodingTimesRawRow[], groups: Map<string, TimingGroup>, allCoderNames: Set<string>,
    manualCodingVariableSet: Set<string> | null, checkCancellation: ScopedCodingExportOptions['checkCancellation']
  ): Promise<void> {
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      if (rowIndex > 0 && rowIndex % 500 === 0) {
        await checkCancellation?.();
        await yieldToEventLoop();
      }

      const row = rows[rowIndex];
      if (!row.unitName || !row.variableId || !row.updatedAt || row.coderAssignmentId === null) {
        continue;
      }

      const variableUnitKey = toManualCodingVariablePairKey(row.unitName, row.variableId);
      if (manualCodingVariableSet && !manualCodingVariableSet.has(variableUnitKey)) {
        continue;
      }

      const group = groups.get(variableUnitKey) ?? {
        unitName: row.unitName, variableId: row.variableId, timestamps: new Map<string, Date[]>()
      };
      groups.set(variableUnitKey, group);
      const coder = row.coderName || 'Unknown';
      allCoderNames.add(coder);
      const timestamps = group.timestamps.get(coder) ?? [];
      timestamps.push(new Date(row.updatedAt));
      group.timestamps.set(coder, timestamps);
    }
  }

  private timingRow({ unitName, variableId, timestamps }: TimingGroup, coderList: string[]) {
    const rowData: { [key: string]: string | number | null } = {
      unit: unitName,
      variable: variableId,
      gesamt: null
    };

    let totalTimeSum = 0;
    let totalValidCodings = 0;

    coderList.forEach((name, i) => {
      const avgTime = calculateAverageCodingTime(timestamps.get(name) ?? []);
      rowData[`coder_${i}`] = avgTime === null ? null : Math.round(avgTime * 100) / 100;
      if (avgTime !== null) {
        totalTimeSum += avgTime;
        totalValidCodings += 1;
      }
    });
    rowData.gesamt = totalValidCodings > 0 ? Math.round((totalTimeSum / totalValidCodings) * 100) / 100 : null;
    return rowData;
  }
}
