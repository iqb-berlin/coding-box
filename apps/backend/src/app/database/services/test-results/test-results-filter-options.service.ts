import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository, SelectQueryBuilder } from 'typeorm';
import { resolveLogExclusions } from './log-exclusions';
import {
  bookletVisitStatus, navigationStatusLabels, visitExclusionParameters
} from './booklet-visit-status';
import type { ResolvedWorkspaceExclusions } from '../workspace/workspace-exclusion-query.util';
import { controllerRunDurations, durationCategory } from './controller-run-duration';
import { Booklet } from '../../entities/booklet.entity';
import { ResponseEntity } from '../../entities/response.entity';
import { statusNumberToString } from '../../utils/response-status-converter';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { applyExclusionsToQuery, excludeAutocoderGeneratedResponses } from './test-results.util';

import {
  applyFlatResponseFilters, FlatResponseFilters, normalizeFlatResponseFilters
} from './flat-response-filters';

@Injectable()
export class TestResultsFilterOptionsService {
  constructor(
    @InjectRepository(ResponseEntity) private readonly responseRepository: Repository<ResponseEntity>,
    private readonly connection: DataSource,
    @Inject(WorkspaceExclusionService) private readonly workspaceExclusionService: WorkspaceExclusionService
  ) {}

  private async queryFlatResponseProcessingDurationOptions(
    bookletIds: number[],
    maxOptions: number,
    processingDurationThresholdMs: number
  ): Promise<Array<{ v: string }>> {
    const limit = Math.max(1, Math.floor(maxOptions));

    return this.connection.query(
      `
        SELECT DISTINCT ${durationCategory('$2')} AS v
        FROM unnest($1::int[]) AS filtered_booklets("bookletId")
        LEFT JOIN LATERAL (${controllerRunDurations('filtered_booklets."bookletId"')}) durations ON TRUE
        ORDER BY v ASC
        LIMIT ${limit}
      `,
      [bookletIds, processingDurationThresholdMs]
    );
  }

  private queryFlatResponseUnitProgressOptions(bookletIds: number[], limit: number, exclusions: ResolvedWorkspaceExclusions): Promise<Array<{ v: string }>> {
    const params = visitExclusionParameters(exclusions);
    const visit = bookletVisitStatus('b.id', 'bi.name', '$2', '$3');
    return this.connection.query(
      `SELECT DISTINCT ${visit} AS v FROM booklet b JOIN bookletinfo bi ON bi.id = b.infoid
       WHERE b.id = ANY($1::int[]) ORDER BY v LIMIT $4`,
      [bookletIds, params.ignoredVisitUnits, params.ignoredVisitUnitsByBooklet, limit]
    );
  }

  private async buildFilterOptionsQuery(workspaceId: number, filters: FlatResponseFilters) {
    const baseQb = this.responseRepository
      .createQueryBuilder('response')
      .innerJoin('response.unit', 'unit')
      .innerJoin('unit.booklet', 'bookletEntity')
      .innerJoin('bookletEntity.person', 'person')
      .innerJoin('bookletEntity.bookletinfo', 'bookletinfo')
      .where('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('person.consider = :consider', { consider: true });
    const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId);
    applyExclusionsToQuery(baseQb, exclusions);
    const logExclusions = await resolveLogExclusions(workspaceId, this.workspaceExclusionService, this.connection.manager, exclusions);
    excludeAutocoderGeneratedResponses(baseQb);

    if (filters.tags) baseQb.innerJoin('unit.tags', 'unitTag');
    applyFlatResponseFilters(baseQb, filters, 'options', logExclusions);

    return { baseQb, exclusions: logExclusions };
  }

  async findFlatResponseFilterOptions(
    workspaceId: number,
    options: {
      code?: string;
      group?: string;
      login?: string;
      booklet?: string;
      unit?: string;
      response?: string;
      responseStatus?: string;
      responseValue?: string;
      tags?: string;
      geogebra?: string;
      audioLow?: string;
      audioLowThreshold?: number | string;
      shortProcessing?: string;
      shortProcessingThresholdMs?: number | string;
      longLoading?: string;
      longLoadingThresholdMs?: number | string;
      processingDurations?: string;
      processingDurationThresholdMs?: number | string;
      unitProgress?: string;
      sessionBrowsers?: string;
      sessionOs?: string;
      sessionScreens?: string;
      sessionIds?: string;
    }
  ): Promise<{
    codes: string[];
    groups: string[];
    logins: string[];
    booklets: string[];
    units: string[];
    responses: string[];
    responseStatuses: string[];
    tags: string[];
    processingDurations: string[];
    unitProgresses: string[];
    sessionBrowsers: string[];
    sessionOs: string[];
    sessionScreens: string[];
    sessionIds: string[];
  }> {
    if (!workspaceId || workspaceId <= 0) {
      throw new Error('Invalid workspaceId provided');
    }

    const MAX_OPTIONS = 500;

    const filters = normalizeFlatResponseFilters(options);

    const { baseQb, exclusions } = await this.buildFilterOptionsQuery(workspaceId, filters);

    // Person, booklet, session and log options depend only on which booklets
    // contain a matching response. Resolve that set once before reading those lists.
    const matches = await baseQb.clone().select('DISTINCT bookletEntity.id', 'id').getRawMany<{ id: number }>();
    const bookletIds = matches.map(row => row.id);
    const booklets = this.connection.createQueryBuilder(Booklet, 'bookletEntity')
      .innerJoin('bookletEntity.person', 'person')
      .innerJoin('bookletEntity.bookletinfo', 'bookletinfo')
      .where('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('bookletEntity.id = ANY(:bookletIds)', { bookletIds });

    const sessions = booklets.clone().innerJoin('bookletEntity.sessions', 'session');
    const tagged = filters.tags ? baseQb : baseQb.clone().innerJoin('unit.tags', 'unitTag');
    const distinctValues = (source: SelectQueryBuilder<ResponseEntity | Booklet>, column: string, nonNull = false) => {
      const query = source.clone().select(`DISTINCT ${column}`, 'v').orderBy('v', 'ASC').limit(MAX_OPTIONS);
      if (nonNull) query.andWhere(`${column} IS NOT NULL`);
      return query.getRawMany<{ v: string }>();
    };

    const [
      codeRows,
      groupRows,
      loginRows,
      bookletRows,
      unitRows,
      responseRows,
      responseStatusRows,
      tagRows,
      sessionBrowserRows,
      sessionOsRows,
      sessionScreenRows,
      sessionIdRows
    ] = await Promise.all([
      distinctValues(booklets, 'person.code'),
      distinctValues(booklets, 'person.group'),
      distinctValues(booklets, 'person.login'),
      distinctValues(booklets, 'bookletinfo.name'),
      distinctValues(baseQb, 'COALESCE(unit.alias, unit.name)'),
      distinctValues(baseQb, 'response.variableid'),
      distinctValues(baseQb, 'response.status'),
      distinctValues(tagged, 'unitTag.tag', true),
      distinctValues(sessions, 'session.browser', true),
      distinctValues(sessions, 'session.os', true),
      distinctValues(sessions, 'session.screen', true),
      distinctValues(sessions, 'session.id', true)
    ]);

    const [processingDurationRows, unitProgressRows] = await Promise.all([
      this.queryFlatResponseProcessingDurationOptions(
        bookletIds,
        MAX_OPTIONS,
        filters.processingDurationThresholdMs
      ),
      this.queryFlatResponseUnitProgressOptions(bookletIds, MAX_OPTIONS, exclusions)
    ]);

    const mapVals = (rows: Array<{ v: string }>) => (rows || []).map(r => String(r.v || '').trim()).filter(Boolean);

    const responseStatuses = Array.from(
      new Set(
        (responseStatusRows || [])
          .map(r => statusNumberToString(Number((r as { v: string | number }).v))
          )
          .filter(
            (v): v is Exclude<ReturnType<typeof statusNumberToString>, null> => v !== null
          )
      )
    );

    const processingDurationsOut = mapVals(processingDurationRows);

    const visitOptions = new Map<string, string>(Object.entries(navigationStatusLabels));
    const unitProgressesOut = mapVals(unitProgressRows).flatMap(value => visitOptions.get(value.toLowerCase()) || []);

    return {
      codes: mapVals(codeRows),
      groups: mapVals(groupRows),
      logins: mapVals(loginRows),
      booklets: mapVals(bookletRows),
      units: mapVals(unitRows),
      responses: mapVals(responseRows),
      responseStatuses,
      tags: mapVals(tagRows),
      processingDurations: processingDurationsOut,
      unitProgresses: unitProgressesOut,
      sessionBrowsers: mapVals(sessionBrowserRows),
      sessionOs: mapVals(sessionOsRows),
      sessionScreens: mapVals(sessionScreenRows),
      sessionIds: mapVals(sessionIdRows)
    };
  }
}
