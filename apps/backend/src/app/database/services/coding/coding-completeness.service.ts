import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Repository, SelectQueryBuilder } from 'typeorm';
import { parseStringPromise } from 'xml2js';
import { getErrorMessage, getErrorStack } from '../../../utils/error.util';
import { CacheService } from '../../../cache/cache.service';
import { ResponseEntity } from '../../entities/response.entity';
import { ExpectedCombinationDto } from '../../../../../../../api-dto/coding/expected-combination.dto';
import { ValidationResultDto } from '../../../../../../../api-dto/coding/validation-result.dto';
import { ValidateCodingCompletenessResponseDto } from '../../../../../../../api-dto/coding/validate-coding-completeness-response.dto';
import { generateExpectedCombinationsHash } from '../../../utils/coding-utils';
import { WorkspacePlayerService } from '../workspace/workspace-player.service';
import {
  applyResolvedExclusionsToQuery,
  ResolvedWorkspaceExclusions,
  WorkspaceExclusionService
} from '../workspace/workspace-exclusion.service';

interface NormalizedExpectedCombination {
  unitKey: string;
  unitAlias: string;
  loginName: string;
  loginCode: string;
  personGroup: string;
  bookletId: string;
  variableId: string;
  variablePage: string;
  variableAnchor: string;
}

@Injectable()
export class CodingCompletenessService {
  private readonly logger = new Logger(CodingCompletenessService.name);

  constructor(
    @InjectRepository(ResponseEntity) private readonly responseRepository: Repository<ResponseEntity>,
    private readonly cacheService: CacheService,
    private readonly workspaceExclusionService: WorkspaceExclusionService,
    private readonly workspacePlayerService: WorkspacePlayerService
  ) {}

  async validateCodingCompleteness(
    workspaceId: number,
    expectedCombinations: ExpectedCombinationDto[],
    page: number = 1,
    pageSize: number = 50
  ): Promise<ValidateCodingCompletenessResponseDto> {
    try {
      const cacheKey = this.cacheService.generateValidationCacheKey(
        workspaceId, generateExpectedCombinationsHash(expectedCombinations)
      );
      const readPage = async () => {
        const cached = await this.cacheService.getPaginatedValidationResults(cacheKey, page, pageSize);
        if (!cached) return null;
        const {
          total, missing, currentPage, totalPages, hasNextPage, hasPreviousPage
        } = cached.metadata;
        return {
          results: cached.results,
          total,
          missing,
          currentPage,
          pageSize: cached.metadata.pageSize,
          totalPages,
          hasNextPage,
          hasPreviousPage,
          cacheKey
        };
      };
      const cached = await readPage();
      if (cached) return cached;

      const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId);
      const replayAssets = new Map<string, Promise<string[]>>();
      const results: ValidationResultDto[] = [];
      for (const expected of expectedCombinations) {
        results.push(await this.validateCombination(workspaceId, expected, exclusions, replayAssets));
      }
      const total = results.length;
      const missing = results.filter(result => result.status === 'MISSING').length;
      const stored = await this.cacheService.storeValidationResults(cacheKey, results, {
        total, missing, timestamp: Date.now()
      });
      if (!stored) this.logger.warn(`Failed to cache validation results for workspace ${workspaceId}`);
      const totalPages = Math.ceil(total / pageSize);
      const start = (page - 1) * pageSize;
      return (await readPage()) ?? {
        results: results.slice(start, Math.min(start + pageSize, total)),
        total,
        missing,
        currentPage: page,
        pageSize,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
        cacheKey
      };
    } catch (error) {
      this.logger.error(
        `Error validating coding completeness: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      throw new Error(
        'Could not validate coding completeness. Please check the database connection or query.'
      );
    }
  }

  private async validateCombination(
    workspaceId: number, expected: ExpectedCombinationDto,
    exclusions: ResolvedWorkspaceExclusions, replayAssets: Map<string, Promise<string[]>>
  ): Promise<ValidationResultDto> {
    const normalized = this.normalizeExpectedCombination(expected);
    const combination = this.buildSafeExpectedCombination(normalized);
    const inputIssues = this.getExpectedCombinationInputIssues(normalized);
    if (inputIssues.length) {
      return {
        combination, status: 'MISSING', responseFound: false, issues: inputIssues
      };
    }

    const queryBuilder = this.responseRepository
      .createQueryBuilder('response')
      .leftJoinAndSelect('response.unit', 'unit')
      .leftJoinAndSelect('unit.booklet', 'booklet')
      .leftJoinAndSelect('booklet.person', 'person')
      .leftJoinAndSelect('booklet.bookletinfo', 'bookletinfo')
      .where('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('person.consider = :consider', { consider: true })
      .andWhere('response.value IS NOT NULL')
      .andWhere('response.value != :empty', { empty: '' });

    this.applyExpectedCombinationFilters(queryBuilder, normalized);
    applyResolvedExclusionsToQuery(queryBuilder, exclusions);

    const response = await queryBuilder.getOne();
    const issues = response ?
      await this.getReplayAssetIssues(workspaceId, response.unit?.name || normalized.unitKey || normalized.unitAlias, replayAssets) :
      ['Keine passende Antwort gefunden.'];
    return {
      combination,
      status: issues.length ? 'MISSING' : 'EXISTS',
      responseFound: Boolean(response),
      ...(issues.length ? { issues } : {})
    };
  }

  private normalizeExpectedCombination(
    expected: ExpectedCombinationDto
  ): NormalizedExpectedCombination {
    return {
      unitKey: this.cleanExpectedValue(expected.unit_key),
      unitAlias: this.cleanExpectedValue(expected.unit_alias),
      loginName: this.cleanExpectedValue(expected.login_name),
      loginCode: this.cleanExpectedValue(expected.login_code),
      personGroup: this.cleanExpectedValue(expected.person_group),
      bookletId: this.cleanExpectedValue(expected.booklet_id),
      variableId: this.cleanExpectedValue(expected.variable_id),
      variablePage: this.cleanExpectedValue(expected.variable_page),
      variableAnchor: this.cleanExpectedValue(expected.variable_anchor)
    };
  }

  private cleanExpectedValue(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
  }

  private getExpectedCombinationInputIssues(
    expected: NormalizedExpectedCombination
  ): string[] {
    const missingFields: string[] = [];
    if (!expected.unitKey && !expected.unitAlias) missingFields.push('unit_key/unit_alias');
    if (!expected.loginName) missingFields.push('login_name/person_login');
    if (!expected.loginCode) missingFields.push('login_code/person_code');
    if (!expected.bookletId) missingFields.push('booklet_id/booklet_name');
    if (!expected.variableId) missingFields.push('variable_id');

    return missingFields.length > 0 ?
      [`Pflichtfelder fehlen: ${missingFields.join(', ')}.`] :
      [];
  }

  private buildSafeExpectedCombination(
    expected: NormalizedExpectedCombination
  ): ExpectedCombinationDto {
    return {
      unit_key: expected.unitKey || expected.unitAlias,
      ...(expected.unitAlias ? { unit_alias: expected.unitAlias } : {}),
      login_name: expected.loginName,
      login_code: expected.loginCode,
      ...(expected.personGroup ? { person_group: expected.personGroup } : {}),
      booklet_id: expected.bookletId,
      variable_id: expected.variableId,
      ...(expected.variablePage ? { variable_page: expected.variablePage } : {}),
      ...(expected.variableAnchor ? { variable_anchor: expected.variableAnchor } : {})
    };
  }

  private applyExpectedCombinationFilters(
    queryBuilder: SelectQueryBuilder<ResponseEntity>,
    expected: NormalizedExpectedCombination
  ): void {
    const unitCandidates = Array.from(
      new Set([expected.unitKey, expected.unitAlias].filter(Boolean))
    ) as string[];

    queryBuilder
      .andWhere(new Brackets(qb => {
        unitCandidates.forEach((unitCandidate, index) => {
          const parameterName = `unitCandidate${index}`;
          const condition = `(unit.name = :${parameterName} OR unit.alias = :${parameterName})`;
          if (index === 0) {
            qb.where(condition, { [parameterName]: unitCandidate });
          } else {
            qb.orWhere(condition, { [parameterName]: unitCandidate });
          }
        });
      }))
      .andWhere('person.login = :loginName', {
        loginName: expected.loginName
      })
      .andWhere('person.code = :loginCode', {
        loginCode: expected.loginCode
      })
      .andWhere('bookletinfo.name = :bookletId', {
        bookletId: expected.bookletId
      })
      .andWhere('response.variableid = :variableId', {
        variableId: expected.variableId
      });

    if (expected.personGroup) {
      queryBuilder.andWhere('person.group = :personGroup', {
        personGroup: expected.personGroup
      });
    }
  }

  private async getReplayAssetIssues(
    workspaceId: number,
    unitName: string,
    cache: Map<string, Promise<string[]>>
  ): Promise<string[]> {
    const normalizedUnitName = unitName.trim().toUpperCase();
    if (!normalizedUnitName) {
      return [];
    }

    if (!cache.has(normalizedUnitName)) {
      cache.set(
        normalizedUnitName,
        this.validateReplayAssetsForUnit(workspaceId, normalizedUnitName)
      );
    }

    return cache.get(normalizedUnitName)!;
  }

  private async validateReplayAssetsForUnit(
    workspaceId: number,
    normalizedUnitName: string
  ): Promise<string[]> {
    const issues: string[] = [];

    try {
      const [unitDef, unitFile] = await Promise.all([
        this.workspacePlayerService.findUnitDef(workspaceId, normalizedUnitName),
        this.workspacePlayerService.findUnit(workspaceId, normalizedUnitName)
      ]);

      if (!unitDef?.length) {
        issues.push(`Unit-Definition fehlt: ${normalizedUnitName}.VOUD.`);
      }

      if (!unitFile?.length) {
        issues.push(`Unit-Datei fehlt: ${normalizedUnitName}.`);
        return issues;
      }

      const playerName = await this.extractNormalizedPlayerIdFromUnitData(
        unitFile[0].data
      );
      const player = await this.workspacePlayerService.findPlayer(
        workspaceId,
        playerName
      );

      if (!player?.length) {
        issues.push(`Player fehlt: ${playerName}.`);
      }
    } catch (error) {
      issues.push(
        `Replay-Dateien konnten nicht geprüft werden: ${getErrorMessage(error)}.`
      );
    }

    return issues;
  }

  private async extractNormalizedPlayerIdFromUnitData(
    unitData: string
  ): Promise<string> {
    const parsed = await parseStringPromise(unitData);
    const playerRef = parsed?.Unit?.DefinitionRef?.[0]?.$?.player;
    if (!playerRef || typeof playerRef !== 'string') {
      throw new Error('Player-Referenz fehlt in der Unit-Datei');
    }
    return this.normalizePlayerId(playerRef);
  }

  private normalizePlayerId(name: string): string {
    const reg = /^(\D+?)[@V-]?((\d+)(\.\d+)?(\.\d+)?(-\S+?)?)?(.\D{3,4})?$/;
    const matches = name.match(reg);
    if (!matches) {
      throw new Error(`Ungültiges Player-ID-Format: ${name}`);
    }

    const module = matches[1] || '';
    const major = parseInt(matches[3], 10) || 0;
    const minor = typeof matches[4] === 'string' ? parseInt(matches[4].substring(1), 10) : 0;
    const patch = typeof matches[5] === 'string' ? parseInt(matches[5].substring(1), 10) : 0;
    return `${module}-${major}.${minor}.${patch}`.toUpperCase();
  }
}
