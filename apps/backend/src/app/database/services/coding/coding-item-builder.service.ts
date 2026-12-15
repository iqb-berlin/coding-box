import { Injectable, Logger, Optional } from '@nestjs/common';
import { getErrorMessage } from '../../../utils/error.util';
import { ResponseEntity } from '../../entities/response.entity';
import {
  statusNumberToString,
  statusStringToNumber
} from '../../utils/response-status-converter';
import { exportedVersions, resolveVersionedExportValues } from './versioned-results-missing-resolver';
import type { ResolvedMissingsProfile } from './missings-profiles.service';
import { generateReplayUrl } from '../../../utils/replay-url.util';
import { CodingFileCacheService } from './coding-file-cache.service';
import {
  extractGeoGebraBase64,
  suppressedGeoGebraValuePlaceholder
} from './geogebra-export.util';
import { CodingReplayAnchorService } from './coding-replay-anchor.service';

export interface CodingItem {
  unit_key: string;
  unit_alias: string;
  person_login: string;
  person_code: string;
  person_group: string;
  booklet_name: string;
  variable_id: string;
  variable_page: string;
  variable_anchor: string;
  status_v1?: string;
  value?: string;
  url?: string;
}

export type CodingVariableAnchorMaps = Map<string, Map<string, string>>;

export interface CodingListResponseRow {
  id: number;
  unitKey: string;
  unitAlias: string | null;
  personLogin: string | null;
  personCode: string | null;
  personGroup: string | null;
  bookletName: string | null;
  variableId: string;
  statusV1: number | null;
}

export interface CodingItemVersionRow extends CodingListResponseRow {
  value: string | null;
  codeV1: number | null;
  scoreV1: number | null;
  statusV2: number | null;
  codeV2: number | null;
  scoreV2: number | null;
  statusV3: number | null;
  codeV3: number | null;
  scoreV3: number | null;
}

export interface VersionedItemOptions {
  workspaceId: number;
  version: keyof typeof exportedVersions;
  exportProfile: ResolvedMissingsProfile;
  authToken?: string;
  serverUrl?: string;
  includeReplayUrls?: boolean;
  includeResponseValues?: boolean;
  includeGeoGebraResponseValues?: boolean;
  variableAnchorMaps?: CodingVariableAnchorMaps;
  snapshotPage?: string;
}

/**
 * Service responsible for building CodingItem objects from ResponseEntity data.
 *
 * Handles:
 * - Extracting person, booklet, and unit information
 * - Building replay URLs
 * - Version-specific data (v1, v2, v3)
 * - Variable page mapping
 */
@Injectable()
export class CodingItemBuilderService {
  private readonly logger = new Logger(CodingItemBuilderService.name);

  constructor(
    private readonly fileCacheService: CodingFileCacheService,
    @Optional() private readonly replayAnchorService?: CodingReplayAnchorService
  ) {}

  private formatStatus(status: number | string | null | undefined): string {
    if (status === null || status === undefined || status === '') {
      return '';
    }

    const statusNumber = typeof status === 'number' ?
      status :
      statusStringToNumber(String(status));
    return statusNumber === null ? '' : statusNumberToString(statusNumber) || '';
  }

  private formatResponseValue(
    value: string | null | undefined,
    includeGeoGebraResponseValues: boolean
  ): string {
    if (!includeGeoGebraResponseValues && extractGeoGebraBase64(value)) {
      return suppressedGeoGebraValuePlaceholder;
    }

    return value ?? '';
  }

  /**
   * Build a basic CodingItem from a ResponseEntity.
   * Used for CODING_INCOMPLETE responses.
   */
  async buildCodingItem(
    response: ResponseEntity,
    authToken: string,
    serverUrl: string,
    workspaceId: number,
    variableAnchorMaps?: CodingVariableAnchorMaps
  ): Promise<CodingItem | null> {
    const unit = response.unit;
    const booklet = unit?.booklet;
    if (!unit || !booklet) return null;
    return this.buildCodingItemFromRow({
      id: response.id,
      unitKey: unit.name,
      unitAlias: unit.alias,
      personLogin: booklet.person?.login ?? null,
      personCode: booklet.person?.code ?? null,
      personGroup: booklet.person?.group ?? null,
      bookletName: booklet.bookletinfo?.name ?? null,
      variableId: response.variableid,
      statusV1: response.status_v1
    }, authToken, serverUrl, workspaceId, variableAnchorMaps);
  }

  async buildCodingItemFromRow(
    row: CodingListResponseRow,
    authToken: string,
    serverUrl: string,
    workspaceId: number,
    variableAnchorMaps?: CodingVariableAnchorMaps,
    snapshotPage?: string
  ): Promise<CodingItem | null> {
    try {
      const unitKey = row.unitKey || '';
      const variableId = row.variableId || '';

      const variablePage = snapshotPage ?? await this.loadVariablePage(unitKey, variableId, workspaceId);

      const loginName = row.personLogin || '';
      const loginCode = row.personCode || '';
      const loginGroup = row.personGroup || '';
      const bookletId = row.bookletName || '';
      const unitAlias = row.unitAlias || '';
      const variableAnchor = await this.resolveVariableAnchor(
        workspaceId,
        unitKey,
        variableId,
        variableAnchorMaps
      );

      const url = generateReplayUrl({
        serverUrl,
        loginName,
        loginCode,
        loginGroup,
        bookletId,
        unitId: unitKey,
        variablePage,
        variableAnchor,
        authToken,
        workspaceId: authToken ? undefined : workspaceId
      });

      return {
        unit_key: unitKey,
        unit_alias: unitAlias,
        person_login: loginName,
        person_code: loginCode,
        person_group: loginGroup,
        booklet_name: bookletId,
        variable_id: variableId,
        variable_page: variablePage,
        variable_anchor: variableAnchor,
        status_v1: this.formatStatus(row.statusV1),
        url
      };
    } catch (error) {
      this.logger.error(
        `Error building coding item for response ${row.id}: ${getErrorMessage(error)}`
      );
      return null;
    }
  }

  async buildCodingItemWithVersionRow(
    row: CodingItemVersionRow,
    options: VersionedItemOptions
  ): Promise<CodingItem | null> {
    const {
      workspaceId, version, exportProfile, authToken = '', serverUrl = '',
      includeResponseValues = true, includeGeoGebraResponseValues = false,
      includeReplayUrls, variableAnchorMaps, snapshotPage
    } = options;
    // A missing profile entry must fail the export, not silently drop a row.
    const values = resolveVersionedExportValues(row, version, exportProfile);
    try {
      const unitKey = row.unitKey || '';
      const variableId = row.variableId || '';

      if (!unitKey || !variableId) {
        return null;
      }

      const variablePage = snapshotPage ?? await this.loadVariablePage(unitKey, variableId, workspaceId);
      const variableAnchor = await this.resolveVariableAnchor(
        workspaceId,
        unitKey,
        variableId,
        variableAnchorMaps
      );

      const loginName = row.personLogin || '';
      const loginCode = row.personCode || '';
      const loginGroup = row.personGroup || '';
      const bookletId = row.bookletName || '';

      const baseItem: CodingItem & Record<string, unknown> = {
        unit_key: unitKey,
        unit_alias: row.unitAlias || '',
        person_login: loginName,
        person_code: loginCode,
        person_group: loginGroup,
        booklet_name: bookletId,
        variable_id: variableId,
        variable_page: variablePage,
        variable_anchor: variableAnchor
      };

      if (includeResponseValues) {
        baseItem.value = this.formatResponseValue(
          row.value,
          includeGeoGebraResponseValues
        );
      }

      for (const value of values) {
        const { key } = value;
        baseItem[`status_${key}`] = this.formatStatus(value.status);
        baseItem[`code_${key}`] = value.code;
        baseItem[`score_${key}`] = value.score;
      }

      if (includeReplayUrls) {
        baseItem.url = generateReplayUrl({
          serverUrl,
          loginName,
          loginCode,
          loginGroup,
          bookletId,
          unitId: unitKey,
          variablePage,
          variableAnchor,
          authToken,
          workspaceId: authToken ? undefined : workspaceId
        });
      }

      return baseItem;
    } catch (error) {
      this.logger.error(
        `Error building coding item with versions for response ${row.id}: ${getErrorMessage(error)}`
      );
      return null;
    }
  }

  /**
   * Get headers for version-specific exports.
   */
  getHeadersForVersion(
    version: 'v1' | 'v2' | 'v3',
    includeResponseValues: boolean = true
  ): string[] {
    const baseHeaders = [
      'unit_key',
      'unit_alias',
      'person_login',
      'person_code',
      'person_group',
      'booklet_name',
      'variable_id',
      'variable_page',
      'variable_anchor'
    ];
    const headers = includeResponseValues ? [...baseHeaders, 'value'] : baseHeaders;

    return headers.concat(exportedVersions[version].flatMap(key => [
      `status_${key}`, `code_${key}`, `score_${key}`
    ]));
  }

  private async loadVariablePage(unitName: string, variableId: string, workspaceId: number): Promise<string> {
    const pages = await this.fileCacheService.loadVoudData(unitName, workspaceId);
    return pages.get(variableId) || '0';
  }

  private async resolveVariableAnchor(
    workspaceId: number,
    unitName: string,
    variableId: string,
    variableAnchorMaps?: CodingVariableAnchorMaps
  ): Promise<string> {
    if (variableAnchorMaps) {
      const anchors = variableAnchorMaps.get(unitName) ?? variableAnchorMaps.get(unitName.trim());
      return anchors?.get(variableId) || variableId;
    }

    return this.replayAnchorService ?
      this.replayAnchorService.resolveVariableAnchor(workspaceId, unitName, variableId) :
      variableId;
  }
}
