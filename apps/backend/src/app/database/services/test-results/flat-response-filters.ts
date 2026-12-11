import { SelectQueryBuilder } from 'typeorm';
import { bookletVisitStatus, visitExclusionParameters } from './booklet-visit-status';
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
  const parsed = Number(String(raw || '').trim() || fallback);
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
  const loadingThreshold = finiteThreshold(options.longLoadingThresholdMs, 5000);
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
    longLoadingOnly: isEnabled(options.longLoading),
    longLoadingThresholdMs: loadingThreshold > 0 ? Math.ceil(loadingThreshold) : 5000,
    processingDurationThresholdMs: finiteThreshold(options.processingDurationThresholdMs, 60000),
    processingDurationMinMs: parseMmSsToMs(options.processingDurationMin),
    processingDurationMaxMs: parseMmSsToMs(options.processingDurationMax),
    processingDurations: parseCsv(options.processingDurations),
    unitProgress: parseCsv(options.unitProgress).map(value => {
      const normalized = value.toLowerCase();
      if (normalized === 'vollständig') return 'complete';
      if (normalized === 'unvollständig') return 'incomplete';
      return normalized;
    }).filter(value => value === 'complete' || value === 'incomplete'),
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

export function applyFlatResponseFilters(qb: ResponseQuery, filters: FlatResponseFilters, purpose: QueryPurpose = 'responses', exclusions?: ResolvedWorkspaceExclusions): void {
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
    const predicate = responseValue.length < 3 ?
      `CASE WHEN person.workspace_id = :workspaceId THEN SUBSTRING(response.value, 1, ${RESPONSE_VALUE_SEARCH_PREFIX_LENGTH}) ILIKE :responseValue END` :
      `LEFT(response.value, ${RESPONSE_VALUE_SEARCH_PREFIX_LENGTH}) ILIKE :responseValue`;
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
  if (filters.longLoadingOnly) {
    qb.andWhere(`EXISTS (SELECT 1 FROM session s WHERE s.bookletid = "bookletEntity"."id"
      AND s.loadcompletems >= :longLoadingThresholdMs)`, { longLoadingThresholdMs: filters.longLoadingThresholdMs });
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
