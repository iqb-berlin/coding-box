import { DataSource, QueryRunner, SelectQueryBuilder } from 'typeorm';
import {
  bookletVisitStatus, normalizeNavigationStatus, visibleLogUnitSql, visitExclusionParameters
} from './booklet-visit-status';
import type { ResolvedWorkspaceExclusions } from '../workspace/workspace-exclusion-query.util';
import { controllerRunDurations, durationCategory } from './controller-run-duration';
import { ResponseEntity } from '../../entities/response.entity';
import { FlatResponseOptions } from './workspace-test-results.types';
import { statusStringToNumber } from '../../utils/response-status-converter';
import { applyFlatResponseTextFilters, createGeoGebraUnitExistsCondition } from './test-results.util';

export const RESPONSE_VALUE_SEARCH_PREFIX_LENGTH = 2000;

const parseCsv = (raw: string | undefined): string[] => String(raw || '')
  .split(',').map(value => value.trim()).filter(Boolean);

const isEnabled = (raw: string | undefined): boolean => ['true', '1', 'yes']
  .includes(String(raw || '').trim().toLowerCase());

const finiteThreshold = (raw: number | string | undefined, fallback: number): number => {
  const parsed = Number(String(raw ?? '').trim() || fallback);
  return Number.isFinite(parsed) ? parsed : fallback;
};

function parseMmSsToMs(raw: string | undefined): number | null {
  const match = String(raw || '').trim().match(/^(\d+):(\d{1,2})$/);
  if (!match) return null;
  const minutes = Number(match[1]);
  const seconds = Number(match[2]);
  if (!Number.isFinite(minutes) || !Number.isFinite(seconds) || seconds >= 60) return null;
  return (minutes * 60 + seconds) * 1000;
}

function parseResponseStatus(raw: string): number | null {
  if (!raw) return null;
  return /^\d+$/.test(raw) ? Number(raw) : statusStringToNumber(raw);
}

export function normalizeFlatResponseFilters(options: Omit<FlatResponseOptions, 'page' | 'limit'>) {
  const loadingThreshold = finiteThreshold(options.longLoadingThresholdMs, 30000);
  const responseStatus = (options.responseStatus || '').trim();
  return {
    code: (options.code || '').trim(),
    group: (options.group || '').trim(),
    login: (options.login || '').trim(),
    booklet: (options.booklet || '').trim(),
    unit: (options.unit || '').trim(),
    response: (options.response || '').trim(),
    responseStatus,
    responseStatusNum: parseResponseStatus(responseStatus),
    responseValue: (options.responseValue || '').trim(),
    tags: (options.tags || '').trim(),
    regexSearch: options.regexSearch === true,
    geogebraOnly: isEnabled(options.geogebra),
    audioLowOnly: isEnabled(options.audioLow),
    hasValueOnly: isEnabled(options.hasValue),
    audioLowThreshold: finiteThreshold(options.audioLowThreshold, 0.9),
    shortProcessingOnly: isEnabled(options.shortProcessing),
    shortProcessingThresholdMs: finiteThreshold(options.shortProcessingThresholdMs, 60000),
    includeResourceTime: options.longLoading === 'resource' || isEnabled(options.longLoading),
    includeUnitTime: options.longLoading === 'unit' || isEnabled(options.longLoading),
    longLoadingThresholdMs: loadingThreshold > 0 ? Math.ceil(loadingThreshold) : 30000,
    processingDurationThresholdMs: finiteThreshold(options.processingDurationThresholdMs, 60000),
    processingDurationMinMs: parseMmSsToMs(options.processingDurationMin),
    processingDurationMaxMs: parseMmSsToMs(options.processingDurationMax),
    processingDurations: parseCsv(options.processingDurations),
    unitProgress: parseCsv(options.unitProgress).map(normalizeNavigationStatus).filter(Boolean),
    sessionBrowsers: parseCsv(options.sessionBrowsers),
    sessionOs: parseCsv(options.sessionOs),
    sessionScreens: parseCsv(options.sessionScreens),
    sessionIds: parseCsv(options.sessionIds).map(Number).filter(value => Number.isFinite(value) && value > 0),
    includeLogAnomalies: isEnabled(options.includeLogAnomalies),
    logAnomalies: parseCsv(options.logAnomalies)
  };
}

export type FlatResponseFilters = ReturnType<typeof normalizeFlatResponseFilters>;
type ResponseQuery = SelectQueryBuilder<ResponseEntity>;
type QueryPurpose = 'responses' | 'options';

export function applyFlatResponseFilters(
  qb: ResponseQuery, filters: FlatResponseFilters, exclusions: ResolvedWorkspaceExclusions, purpose: QueryPurpose = 'responses'
): void {
  if (purpose === 'options') {
    applyFilterOptionText(qb, filters);
  } else {
    applyFlatResponseTextFilters(qb, filters);
  }
  applyResponseFilters(qb, filters, purpose);
  applyProcessingFilters(qb, filters);
  if (filters.unitProgress.length) {
    const visit = bookletVisitStatus('"bookletEntity"."id"', 'bookletinfo.name', ':ignoredVisitUnits', ':ignoredVisitUnitsByBooklet');
    qb.andWhere(`${visit} IN (:...unitProgress)`, { unitProgress: filters.unitProgress, ...visitExclusionParameters(exclusions) });
  }
  applySessionFilters(qb, filters, purpose);
}

function applyFilterOptionText(qb: ResponseQuery, filters: FlatResponseFilters): void {
  const {
    code, group, login, booklet, unit, response
  } = filters;
  if (code) qb.andWhere('person.code ILIKE :code', { code: `%${code}%` });
  if (group) qb.andWhere('person.group ILIKE :group', { group: `%${group}%` });
  if (login) qb.andWhere('person.login ILIKE :login', { login: `%${login}%` });
  if (booklet) qb.andWhere('bookletinfo.name ILIKE :booklet', { booklet: `%${booklet}%` });
  if (unit) qb.andWhere('(unit.alias ILIKE :unit OR unit.name ILIKE :unit)', { unit: `%${unit}%` });
  if (response) qb.andWhere('response.variableid ILIKE :response', { response: `%${response}%` });
}

function applyResponseFilters(qb: ResponseQuery, filters: FlatResponseFilters, purpose: QueryPurpose): void {
  const {
    responseStatus, responseStatusNum, responseValue, tags, geogebraOnly, audioLowOnly, audioLowThreshold, hasValueOnly
  } = filters;
  if (responseStatus) {
    if (responseStatusNum === null) {
      qb.andWhere('1=0');
    } else {
      qb.andWhere('response.status = :responseStatusNum', {
        responseStatusNum
      });
    }
  }
  if (responseValue) {
    // Short terms have no searchable trigram. Read only the displayed prefix
    // after the workspace join instead of inspecting values in other workspaces.
    const operator = /^[0-9]+$/.test(responseValue) ? 'LIKE' : 'ILIKE';
    const predicate = responseValue.length < 3 ?
      `CASE WHEN person.workspace_id = :workspaceId THEN SUBSTRING(response.value, 1, ${RESPONSE_VALUE_SEARCH_PREFIX_LENGTH}) ${operator} :responseValue END` :
      `LEFT(response.value, ${RESPONSE_VALUE_SEARCH_PREFIX_LENGTH}) ${operator} :responseValue`;
    qb.andWhere(
      predicate,
      { responseValue: `%${responseValue}%` }
    );
  }
  if (tags) {
    if (purpose === 'options') {
      qb.andWhere('unitTag.tag ILIKE :tags', { tags: `%${tags}%` });
    } else {
      qb.andWhere(
        `EXISTS (
          SELECT 1
          FROM unit_tag matching_tag
          WHERE matching_tag."unitId" = unit.id
            AND matching_tag.tag ILIKE :tags
        )`,
        { tags: `%${tags}%` }
      );
    }
  }

  if (geogebraOnly) {
    qb.andWhere(
      createGeoGebraUnitExistsCondition('unit')
    );
  }

  if (audioLowOnly) {
    qb.andWhere('response.variableid ILIKE :audioPrefix', {
      audioPrefix: 'audio%'
    });
    qb.andWhere("response.value ~ '^\\s*-?\\d+(\\.\\d+)?\\s*$'");
    qb.andWhere('(response.value::double precision) < :audioLowThreshold', {
      audioLowThreshold
    });
  }

  if (hasValueOnly) {
    qb.andWhere(
      `CASE WHEN person.workspace_id = :workspaceId THEN
        CASE WHEN BTRIM(SUBSTRING(response.value, 1, 16)) NOT IN ('', '[', '[]') THEN TRUE
          ELSE BTRIM(response.value) NOT IN ('', '[]') END
      END`
    );
  }
}

function applyProcessingFilters(qb: ResponseQuery, filters: FlatResponseFilters): void {
  const {
    shortProcessingOnly, shortProcessingThresholdMs, processingDurationMinMs, processingDurationMaxMs
  } = filters;
  const conditions: string[] = [];
  if (shortProcessingOnly) conditions.push('duration_ms < :shortProcessingThresholdMs');
  if (processingDurationMinMs !== null) conditions.push('duration_ms >= :processingDurationMinMs');
  if (processingDurationMaxMs !== null) conditions.push('duration_ms <= :processingDurationMaxMs');
  if (filters.processingDurations.length) {
    conditions.push(`${durationCategory(':processingDurationThresholdMs')} IN (:...processingDurations)`);
  }
  if (conditions.length) {
    const runs = controllerRunDurations('"bookletEntity"."id"');
    // LEFT JOIN retains booklets with no controller events for the unknown category.
    qb.andWhere(`EXISTS (SELECT 1 FROM (VALUES (1)) seed(n)
      LEFT JOIN LATERAL (${runs}) durations ON TRUE WHERE ${conditions.join(' AND ')})`, {
      shortProcessingThresholdMs,
      processingDurationMinMs,
      processingDurationMaxMs,
      processingDurationThresholdMs: filters.processingDurationThresholdMs,
      processingDurations: filters.processingDurations
    });
  }
}

function applySessionFilters(qb: ResponseQuery, filters: FlatResponseFilters, purpose: QueryPurpose): void {
  // Dimensions deliberately use separate EXISTS clauses and can match different sessions.
  const {
    sessionBrowsers, sessionOs, sessionScreens, sessionIds
  } = filters;
  if (sessionBrowsers.length > 0) {
    qb.andWhere(
      `EXISTS (
        SELECT 1 FROM session s
        WHERE s.bookletid = "bookletEntity"."id"
          AND s.browser IN (:...sessionBrowsers)
      )`,
      { sessionBrowsers }
    );
  }
  if (sessionOs.length > 0) {
    qb.andWhere(
      `EXISTS (
        SELECT 1 FROM session s
        WHERE s.bookletid = "bookletEntity"."id"
          AND s.os IN (:...sessionOs)
      )`,
      { sessionOs }
    );
  }
  if (sessionScreens.length > 0) {
    qb.andWhere(
      `EXISTS (
        SELECT 1 FROM session s
        WHERE s.bookletid = "bookletEntity"."id"
          AND s.screen IN (:...sessionScreens)
      )`,
      { sessionScreens }
    );
  }
  if (purpose !== 'options' && sessionIds.length > 0) {
    qb.andWhere(
      `EXISTS (
        SELECT 1 FROM session s
        WHERE s.bookletid = "bookletEntity"."id"
          AND s.id IN (:...sessionIds)
      )`,
      { sessionIds }
    );
  }
}

// A STARTED/ENDED pair passes exactly when the largest possible gap passes.
const unitLoadingDuration = "MAX(ul.ts) FILTER (WHERE ul.key = 'ENDED') - MIN(ul.ts) FILTER (WHERE ul.key = 'STARTED')";

export async function findLongLoadingUnitIds(
  connection: DataSource | QueryRunner, workspaceId: number, thresholdMs: number
): Promise<number[]> {
  const rows: { unitid: number }[] = await connection.query(
    `SELECT ul.unitid FROM unitlog ul
     JOIN unit u ON u.id = ul.unitid
     JOIN booklet b ON b.id = u.bookletid
     JOIN persons p ON p.id = b.personid
     WHERE p.workspace_id = $1 AND p.consider AND ul.key IN ('STARTED', 'ENDED') AND ul.ts > 0
     GROUP BY ul.unitid
     HAVING ${unitLoadingDuration} >= $2`,
    [workspaceId, thresholdMs]
  );
  return rows.map(row => row.unitid);
}

export async function buildLongLoadingFilter(
  connection: DataSource | QueryRunner, workspaceId: number, filters: FlatResponseFilters, exclusions: ResolvedWorkspaceExclusions
) {
  if (!filters.includeResourceTime && !filters.includeUnitTime) return undefined;

  const parameters: { longLoadingThresholdMs: number; slowUnitIds?: number[] } = {
    longLoadingThresholdMs: filters.longLoadingThresholdMs
  };
  const sessionCondition = `EXISTS (SELECT 1 FROM session s WHERE s.bookletid = "bookletEntity"."id"
    AND COALESCE(s.loadcompletems, 0) >= :longLoadingThresholdMs)`;
  if (!filters.includeUnitTime) return { condition: sessionCondition, parameters };

  const textFilters = [
    filters.code, filters.group, filters.login, filters.booklet, filters.unit, filters.response, filters.responseValue, filters.tags
  ];
  let unitCondition: string;
  if (textFilters.some(Boolean)) {
    // With candidate units already narrowed, use the unitlog(unitid) index.
    unitCondition = `EXISTS (
      SELECT 1 FROM unitlog ul WHERE ul.unitid = unit.id AND ul.key IN ('STARTED', 'ENDED') AND ul.ts > 0
      HAVING ${unitLoadingDuration} >= :longLoadingThresholdMs
    )`;
  } else {
    // Broad filters reuse the same slow units across page, count and option queries.
    parameters.slowUnitIds = await findLongLoadingUnitIds(connection, workspaceId, filters.longLoadingThresholdMs);
    unitCondition = parameters.slowUnitIds.length ? 'unit.id = ANY(:slowUnitIds)' : 'FALSE';
  }
  if (exclusions.globalIgnoredUnits.length || exclusions.testletIgnoredUnits.length) {
    unitCondition = `(${unitCondition} AND ${visibleLogUnitSql('unit', 'bookletinfo.name')})`;
    Object.assign(parameters, visitExclusionParameters(exclusions));
  }
  const condition = filters.includeResourceTime ? `(${sessionCondition} OR ${unitCondition})` : unitCondition;
  return { condition, parameters };
}
