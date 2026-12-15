import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, Not } from 'typeorm';
import { SaveCodingProgressDto } from '../../../admin/coding-job/dto/save-coding-progress.dto';
import { sortUnitsContinuous, sortUnitsAlternating, getLatestCode } from '../../../utils/coding-utils';
import { CodingJob } from '../../entities/coding-job.entity';
import { CodingJobVariableBundle } from '../../entities/coding-job-variable-bundle.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { VariableBundle } from '../../entities/variable-bundle.entity';
import { ResponseEntity } from '../../entities/response.entity';
import { isExcludedByResolvedExclusions, WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import {
  DERIVE_ERROR_STATUS, MANUAL_CODING_DEFAULT_CANDIDATE_STATUSES
} from '../../utils/manual-coding-candidate.util';
import { EXCLUDED_STATUSES, statusStringToNumber } from '../../utils/response-status-converter';
import { getAggregationVariableKey, isAggregatableValue } from './aggregation-metrics.util';
import { ReplayCodingProgressEntryDto, ReplayCodingSessionDto, ReplayCodingSessionUnitDto } from '../../../../../../../api-dto/coding/replay-coding-session.dto';
import { CodingJobQueryService } from './coding-job-query.service';
import { CodingJobSchemeService } from './coding-job-scheme.service';
import {
  CodingJobBundleVariableStatus, CodingJobBundleContext, CodingJobBundleTarget, CodingJobNavigationUnit
} from './coding-job.types';

function hasAutomaticResult(response: ResponseEntity, latest: ReturnType<typeof getLatestCode>): boolean {
  // The autocoder can create a derived response that still needs manual coding.
  if (latest.code === null) return false;

  // Imported rows can still carry the database defaults code_v1=score_v1=0.
  // A genuine code 0 on a completed response must remain visible.
  if (latest.version !== 'v1' || String(latest.code) !== '0' || String(latest.score) !== '0') return true;
  const status = response.status_v1;
  return status !== null && !EXCLUDED_STATUSES.includes(status) &&
    status !== statusStringToNumber('VALUE_CHANGED') && status !== DERIVE_ERROR_STATUS &&
    !MANUAL_CODING_DEFAULT_CANDIDATE_STATUSES.includes(status);
}

@Injectable()
export class CodingJobReplayService {
  constructor(
    @InjectRepository(CodingJob)
    private readonly codingJobRepository: Repository<CodingJob>,
    @InjectRepository(CodingJobVariableBundle)
    private readonly codingJobVariableBundleRepository: Repository<CodingJobVariableBundle>,
    @InjectRepository(CodingJobUnit)
    private readonly codingJobUnitRepository: Repository<CodingJobUnit>,
    @InjectRepository(VariableBundle)
    private readonly variableBundleRepository: Repository<VariableBundle>,
    @InjectRepository(ResponseEntity)
    private readonly responseRepository: Repository<ResponseEntity>,
    private readonly workspaceExclusionService: WorkspaceExclusionService,
    private readonly query: CodingJobQueryService,
    private readonly scheme: CodingJobSchemeService
  ) {}

  async getCodingProgress(
    codingJobId: number
  ): Promise<Record<string, SaveCodingProgressDto['selectedCode']>> {
    const codingJob = await this.codingJobRepository.findOne({
      where: { id: codingJobId }
    });

    if (!codingJob) {
      throw new NotFoundException(
        `Coding job with ID ${codingJobId} not found`
      );
    }

    const codingJobUnits = await this.query.getEffectiveVisibleCodingJobUnits(
      codingJob
    );

    return this.buildCodingProgress(codingJobUnits, codingJob.workspace_id);
  }

  private async buildCodingProgress(
    codingJobUnits: CodingJobUnit[],
    workspaceId: number
  ): Promise<Record<string, ReplayCodingProgressEntryDto>> {
    const codedUnits = codingJobUnits.filter(
      unit => unit.code !== null && unit.code >= 0
    );
    const codingSchemesByUnit = await this.scheme.getCodingSchemesForUnits(
      codedUnits,
      workspaceId
    );

    const progressMap: Record<string, ReplayCodingProgressEntryDto> = {};

    const setProgressEntry = (unit: CodingJobUnit, compositeKey: string) => {
      const progressCode = unit.code ?? unit.coding_issue_option;
      if (progressCode === null) {
        return;
      }

      const codingScheme = progressCode >= 0 ?
        codingSchemesByUnit.get(unit) :
        undefined;
      let code: string | undefined;
      let label: string | undefined;

      if (codingScheme) {
        const variableCoding = this.scheme.findVariableCoding(
          codingScheme,
          unit.variable_id
        );
        if (variableCoding?.codes) {
          const codeEntry = variableCoding.codes.find(
            c => Number(c.id) === progressCode
          );
          if (codeEntry) {
            code = codeEntry.code;
            label = codeEntry.label;
          }
        }
      }

      progressMap[compositeKey] = {
        id: progressCode,
        code,
        label
      };

      if (unit.score !== null) {
        progressMap[compositeKey].score = unit.score;
      }

      if (unit.coding_issue_option !== null) {
        progressMap[compositeKey].codingIssueOption =
          unit.coding_issue_option;
      }
    };

    codingJobUnits.forEach(unit => {
      const compositeKey = this.query.getCodingJobUnitProgressKey(unit);

      if (unit.is_open) {
        progressMap[`${compositeKey}:open`] = {
          id: -1,
          code: '',
          label: 'OPEN'
        };
        if (this.query.codingJobUnitRequiresIssueReview(unit)) {
          setProgressEntry(unit, compositeKey);
        }
      } else if (unit.code !== null) {
        setProgressEntry(unit, compositeKey);
      }
    });

    return progressMap;
  }

  async getCodingNotes(codingJobId: number): Promise<Record<string, string>> {
    const codingJob = await this.codingJobRepository.findOne({
      where: { id: codingJobId }
    });

    if (!codingJob) {
      throw new NotFoundException(
        `Coding job with ID ${codingJobId} not found`
      );
    }

    const codingJobUnits = await this.query.getEffectiveVisibleCodingJobUnits(
      codingJob
    );

    return this.buildCodingNotes(codingJobUnits);
  }

  private buildCodingNotes(
    codingJobUnits: CodingJobUnit[]
  ): Record<string, string> {
    const notesMap: Record<string, string> = {};

    codingJobUnits.forEach(unit => {
      if (unit.notes) {
        const compositeKey = this.query.getCodingJobUnitProgressKey(unit);
        notesMap[compositeKey] = unit.notes;
      }
    });

    return notesMap;
  }

  private bundleOrdering(bundles: CodingJobVariableBundle[], globalMode: string) {
    return new Map(bundles.map(bundle => [
      bundle.variable_bundle_id, bundle.case_ordering_mode || globalMode
    ]));
  }

  private navigationGroups(visible: CodingJobUnit[], modes: Map<number, string>, globalMode: string) {
    const groups = new Map<number | null, CodingJobUnit[]>();
    for (const id of modes.keys()) groups.set(id, []);
    groups.set(null, []);
    for (const unit of visible) {
      const key = unit.variable_bundle_id || null;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(unit);
    }
    return Array.from(groups, ([id, units]) => {
      const mode = id === null ? globalMode : modes.get(id) || globalMode;
      const compareCases = mode === 'alternating' ? sortUnitsAlternating : sortUnitsContinuous;
      // Start and navigation read the same cases in potentially different database orders.
      const compare = (a: CodingJobUnit, b: CodingJobUnit) => compareCases(a, b) || a.id - b.id;
      return { units, compare };
    });
  }

  // The replay reads scalar columns only. Keep the same property names without
  // constructing thousands of entities or fetching unused comments and dates.
  private readReplayUnits(jobId: number, view: 'start' | 'openStart' | 'session') {
    const columns: (keyof CodingJobUnit)[] = [
      'id', 'response_id', 'unit_name', 'unit_alias', 'variable_id', 'variable_anchor',
      'booklet_name', 'person_login', 'person_code', 'person_group', 'variable_bundle_id'
    ];
    if (view === 'session') {
      // Open-only sessions still need all cases for progress, notes and bundle context.
      columns.push('code', 'score', 'coding_issue_option', 'is_open', 'notes', 'aggregated_bundle_response_ids');
    }

    return this.codingJobUnitRepository.createQueryBuilder('unit')
      .select(columns.map(column => `unit.${column} AS ${column}`))
      .where({ coding_job_id: jobId, ...(view === 'openStart' ? { is_open: true } : {}) })
      .getRawMany<CodingJobUnit>();
  }

  /** Start needs one URL. Keep the same locale comparison and bundle order as
   * navigation, without sorting the whole job or resolving peers and contexts. */
  async getCodingJobStart(job: CodingJob, onlyOpen: boolean) {
    const [bundles, units, exclusions] = await Promise.all([
      this.codingJobVariableBundleRepository.find({
        where: { coding_job_id: job.id }, order: { id: 'ASC' }
      }),
      this.readReplayUnits(job.id, onlyOpen ? 'openStart' : 'start'),
      this.workspaceExclusionService.resolveExclusionsForQueries(job.workspace_id)
    ]);
    const visible = units.filter(unit => !isExcludedByResolvedExclusions(
      exclusions, unit.booklet_name, unit.unit_name
    ));
    const mode = job.case_ordering_mode || 'continuous';
    const group = this.navigationGroups(visible, this.bundleOrdering(bundles, mode), mode)
      .find(bucket => bucket.units.length);
    if (!group) return { total: 0, first: null };

    const first = group.units.reduce((best, unit) => (group.compare(unit, best) < 0 ? unit : best));
    return {
      total: visible.length,
      first: {
        responseId: first.response_id,
        unitName: first.unit_name,
        unitAlias: first.unit_alias,
        variableId: first.variable_id,
        variableAnchor: first.variable_anchor,
        bookletName: first.booklet_name,
        personLogin: first.person_login,
        personCode: first.person_code,
        personGroup: first.person_group
      }
    };
  }

  async getCodingJobUnits(
    codingJobId: number,
    onlyOpen: boolean = false
  ): Promise<CodingJobNavigationUnit[]> {
    const codingJob = await this.codingJobRepository.findOne({
      where: { id: codingJobId },
      relations: { codingJobCoders: { user: true } }
    });
    if (!codingJob) {
      return [];
    }

    const bundles = await this.codingJobVariableBundleRepository.find({
      where: { coding_job_id: codingJobId },
      order: { id: 'ASC' }
    });

    const codingJobUnits = await this.codingJobUnitRepository.find({
      where: { coding_job_id: codingJobId },
      select: {
        id: true,
        response_id: true,
        unit_name: true,
        unit_alias: true,
        variable_id: true,
        variable_anchor: true,
        booklet_name: true,
        person_login: true,
        person_code: true,
        person_group: true,
        notes: true,
        variable_bundle_id: true,
        aggregated_bundle_response_ids: true,
        code: true,
        score: true,
        is_open: true
      }
    });
    const exclusions =
      await this.workspaceExclusionService.resolveExclusionsForQueries(
        codingJob.workspace_id
      );
    const visibleCodingJobUnits = codingJobUnits.filter(
      unit => !isExcludedByResolvedExclusions(
        exclusions,
        unit.booklet_name,
        unit.unit_name
      )
    );

    return this.buildCodingJobNavigationUnits(
      codingJob,
      bundles,
      visibleCodingJobUnits,
      onlyOpen,
      true
    );
  }

  async getCodingJobReplaySession(
    codingJobId: number,
    workspaceId: number,
    onlyOpen: boolean = false
  ): Promise<ReplayCodingSessionDto> {
    const startedAt = Date.now();
    const codingJob = await this.codingJobRepository.findOne({
      where: { id: codingJobId, workspace_id: workspaceId }
    });
    const jobLoadedAt = Date.now();

    if (!codingJob) {
      throw new NotFoundException(
        `Coding job with ID ${codingJobId} not found`
      );
    }

    const [bundles, codingJobUnits, exclusions] = await Promise.all([
      this.codingJobVariableBundleRepository.find({
        where: { coding_job_id: codingJobId },
        order: { id: 'ASC' }
      }),
      this.readReplayUnits(codingJobId, 'session'),
      this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId)
    ]);
    const contextLoadedAt = Date.now();
    const visibleCodingJobUnits = codingJobUnits.filter(
      unit => !isExcludedByResolvedExclusions(
        exclusions,
        unit.booklet_name,
        unit.unit_name
      )
    );
    const effectiveCodingJobUnits =
      await this.query.applyCodingIssueReviewOverlays(
        codingJob,
        visibleCodingJobUnits
      );
    const reviewOverlaysAppliedAt = Date.now();

    const navigationUnits = await this.buildCodingJobNavigationUnits(
      codingJob,
      bundles,
      visibleCodingJobUnits,
      onlyOpen,
      false
    );
    const units: ReplayCodingSessionUnitDto[] = navigationUnits.map(unit => ({
      responseId: unit.responseId,
      unitName: unit.unitName,
      unitAlias: unit.unitAlias,
      variableId: unit.variableId,
      variableAnchor: unit.variableAnchor,
      variablePage: unit.variablePage,
      bookletName: unit.bookletName,
      personLogin: unit.personLogin,
      personCode: unit.personCode,
      personGroup: unit.personGroup,
      variableBundleId: unit.variableBundleId,
      bundleContext: unit.bundleContext
    }));
    const unitsBuiltAt = Date.now();
    const progress = await this.buildCodingProgress(
      effectiveCodingJobUnits,
      workspaceId
    );
    const progressBuiltAt = Date.now();
    const notes = this.buildCodingNotes(effectiveCodingJobUnits);
    const notesBuiltAt = Date.now();
    const job = {
      status: codingJob.status,
      comment: codingJob.comment ?? null,
      showScore: codingJob.showScore,
      allowComments: codingJob.allowComments,
      suppressGeneralInstructions: codingJob.suppressGeneralInstructions
    };
    const responsePreparedAt = Date.now();

    return {
      units,
      progress,
      notes,
      job,
      serverTimings: {
        loadJobMs: jobLoadedAt - startedAt,
        loadContextMs: contextLoadedAt - jobLoadedAt,
        reviewOverlaysMs: reviewOverlaysAppliedAt - contextLoadedAt,
        buildUnitsMs: unitsBuiltAt - reviewOverlaysAppliedAt,
        buildProgressMs: progressBuiltAt - unitsBuiltAt,
        buildNotesMs: notesBuiltAt - progressBuiltAt,
        finalizeResponseMs: responsePreparedAt - notesBuiltAt,
        totalMs: responsePreparedAt - startedAt
      }
    };
  }

  private async buildCodingJobNavigationUnits(
    codingJob: CodingJob,
    bundles: CodingJobVariableBundle[],
    visibleCodingJobUnitsForContext: CodingJobUnit[],
    onlyOpen: boolean,
    includePeerCoders: boolean
  ): Promise<CodingJobNavigationUnit[]> {
    const globalMode = codingJob.case_ordering_mode || 'continuous';
    const bundleModes = this.bundleOrdering(bundles, globalMode);
    const visibleCodingJobUnits = onlyOpen ?
      visibleCodingJobUnitsForContext.filter(unit => unit.is_open) :
      visibleCodingJobUnitsForContext;

    // Detect double coding and other coders in the same logical coding scope.
    const otherCodersMap = new Map<number, Set<string>>();
    const currentCoderIds = new Set(
      (codingJob.codingJobCoders || []).map(cjc => cjc.user_id)
    );

    if (includePeerCoders && visibleCodingJobUnits.length > 0) {
      const responseIds = visibleCodingJobUnits.map(unit => unit.response_id);
      const otherUnits = await this.codingJobUnitRepository.find({
        where: {
          response_id: In(responseIds),
          coding_job_id: Not(codingJob.id)
        },
        relations: { coding_job: { codingJobCoders: { user: true } } }
      });

      otherUnits.forEach(unit => {
        const otherJob = unit.coding_job;
        if (
          !otherJob ||
          otherJob.workspace_id !== codingJob.workspace_id ||
          !this.isComparableDoubleCodingScope(codingJob, otherJob)
        ) {
          return;
        }

        if (!otherCodersMap.has(unit.response_id)) {
          otherCodersMap.set(unit.response_id, new Set<string>());
        }
        const coderSet = otherCodersMap.get(unit.response_id)!;
        otherJob.codingJobCoders?.forEach(cjc => {
          if (currentCoderIds.has(cjc.user_id)) {
            return;
          }
          if (cjc.user) {
            coderSet.add(cjc.user.username || `Coder ${cjc.user_id}`);
          }
        });
      });
    }

    const sortedUnits = this.navigationGroups(visibleCodingJobUnits, bundleModes, globalMode)
      .flatMap(({ units, compare }) => units.sort(compare));

    const variablePageMaps = await this.scheme.getVariablePageMapsForUnits(
      visibleCodingJobUnitsForContext,
      codingJob.workspace_id
    );
    const variableAnchorMaps = await this.scheme.getVariableAnchorMapsForUnits(
      visibleCodingJobUnitsForContext,
      codingJob.workspace_id
    );
    const bundleContextByResponseId =
      await this.getCodingJobBundleContextsForUnits(
        sortedUnits,
        bundles,
        bundleModes,
        globalMode,
        variablePageMaps,
        variableAnchorMaps,
        codingJob.workspace_id,
        visibleCodingJobUnitsForContext
      );

    return sortedUnits.map(unit => {
      const otherCoders = Array.from(
        otherCodersMap.get(unit.response_id) || []
      );
      const variablePage =
        variablePageMaps.get(unit.unit_name)?.get(unit.variable_id) || '0';
      const variableAnchor =
        variableAnchorMaps.get(unit.unit_name)?.get(unit.variable_id) ||
        unit.variable_anchor;
      return {
        responseId: unit.response_id,
        unitName: unit.unit_name,
        unitAlias: unit.unit_alias,
        variableId: unit.variable_id,
        variableAnchor,
        variablePage,
        bookletName: unit.booklet_name,
        personLogin: unit.person_login,
        personCode: unit.person_code,
        personGroup: unit.person_group,
        notes: unit.notes,
        variableBundleId: unit.variable_bundle_id,
        bundleContext: bundleContextByResponseId.get(unit.response_id) || null,
        isDoubleCoded: otherCoders.length > 0,
        otherCoders: otherCoders
      };
    });
  }

  private getCodingJobBundleUnitCaseKey(
    unit: Pick<
      CodingJobUnit,
    | 'person_login'
    | 'person_code'
    | 'person_group'
    | 'booklet_name'
    >
  ): string {
    return [
      unit.person_login,
      unit.person_code,
      unit.person_group,
      unit.booklet_name
    ].join('\u0000');
  }

  private getCodingJobBundleResponseCaseKey(
    response: ResponseEntity
  ): string {
    return [
      response.unit?.booklet?.person?.login || '',
      response.unit?.booklet?.person?.code || '',
      response.unit?.booklet?.person?.group || '',
      response.unit?.booklet?.bookletinfo?.name || ''
    ].join('\u0000');
  }

  private getCodingJobBundleTargets(
    bundledUnits: CodingJobUnit[],
    variableBundleById: Map<number, VariableBundle>
  ): CodingJobBundleTarget[] {
    const targets = new Map<string, CodingJobBundleTarget>();
    const processedBundleCases = new Set<string>();

    bundledUnits.forEach(unit => {
      const bundleId = unit.variable_bundle_id;
      if (bundleId === null) {
        return;
      }

      const variableBundle = variableBundleById.get(bundleId);
      if (!variableBundle) {
        return;
      }

      const caseKey = this.getCodingJobBundleUnitCaseKey(unit);
      const bundleCaseKey = `${caseKey}\u0000${bundleId}`;
      if (processedBundleCases.has(bundleCaseKey)) {
        return;
      }
      processedBundleCases.add(bundleCaseKey);

      const [login, code, personGroup, bookletName] = caseKey.split('\u0000');
      (variableBundle.variables || []).forEach(variable => {
        const variableKey = getAggregationVariableKey(
          variable.unitName,
          variable.variableId
        );
        targets.set(`${caseKey}\u0000${variableKey}`, {
          login,
          code,
          person_group: personGroup,
          booklet_name: bookletName,
          unit_name: variable.unitName.toUpperCase(),
          variable_id: variable.variableId
        });
      });
    });

    return Array.from(targets.values());
  }

  private getCodingJobBundleVariableStatus(
    response: ResponseEntity | undefined,
    manualUnit: CodingJobUnit | undefined,
    aggregatedIds?: number[] | null
  ): {
    status: CodingJobBundleVariableStatus;
    code: number | null;
    score: number | null;
    source: 'manual' | 'auto' | 'none';
  } {
    const unassigned = { code: null, score: null, source: 'none' as const };
    const manual = { code: manualUnit?.code ?? null, score: manualUnit?.score ?? null, source: 'manual' as const };
    if (manual.code !== null) return { ...manual, status: 'manual-coded' };

    // An actual result (e.g. -98 from answer preparation) takes precedence
    // over the original selection. -111 marks legacy aggregation, not a result.
    if (response) {
      const latest = getLatestCode(response);
      if (latest.version === 'v2' && Number(latest.code) === -111) {
        return { ...unassigned, status: 'aggregated' };
      }
      if (hasAutomaticResult(response, latest)) {
        return {
          status: 'auto-coded', code: latest.code, score: latest.score, source: 'auto'
        };
      }
    }
    // New regular tasks start with is_open = false even before the first coding decision.
    if (manualUnit) return { ...manual, status: 'manual-open' };
    if (!response) return { ...unassigned, status: 'not-available' };
    if (aggregatedIds?.includes(response.id)) return { ...unassigned, status: 'aggregated' };

    const displayed = (response.status_v1 ?? response.status) === statusStringToNumber('DISPLAYED');
    return { ...unassigned, status: displayed && !isAggregatableValue(response.value) ? 'empty' : 'not-coded' };
  }

  private selectBundleResponse(
    candidates: ResponseEntity[] | undefined,
    unit: CodingJobUnit,
    manualUnits: Map<number, CodingJobUnit>
  ): ResponseEntity | undefined {
    if (!candidates || candidates.length === 1) return candidates?.[0];

    // Subforms can share a variable. Resolve the job's assignment before
    // falling back to the lowest response ID for otherwise equivalent rows.
    return candidates.find(row => row.id === unit.response_id) ??
      candidates.find(row => manualUnits.get(row.id)?.variable_bundle_id === unit.variable_bundle_id) ??
      candidates.find(row => unit.aggregated_bundle_response_ids?.includes(row.id)) ??
      candidates[0];
  }

  private async getCodingJobBundleContextsForUnits(
    units: CodingJobUnit[],
    codingJobBundles: CodingJobVariableBundle[],
    bundleModes: Map<number, string>,
    globalMode: string,
    variablePageMaps: Map<string, Map<string, string>>,
    variableAnchorMaps: Map<string, Map<string, string>>,
    workspaceId: number,
    contextUnits: CodingJobUnit[] = units
  ): Promise<Map<number, CodingJobBundleContext>> {
    const bundledUnits = units.filter(
      unit => unit.variable_bundle_id !== null
    );
    if (bundledUnits.length === 0) {
      return new Map();
    }

    const bundleIds = Array.from(
      new Set(
        bundledUnits
          .map(unit => unit.variable_bundle_id)
          .filter((bundleId): bundleId is number => bundleId !== null)
      )
    );
    const variableBundles = await this.variableBundleRepository.find({
      where: {
        id: In(bundleIds),
        workspace_id: workspaceId
      }
    });
    const variableBundleById = new Map(
      variableBundles.map(bundle => [bundle.id, bundle])
    );
    const caseKeys = new Set(
      bundledUnits.map(unit => this.getCodingJobBundleUnitCaseKey(unit))
    );
    const contextBundledUnits = contextUnits.filter(
      unit => unit.variable_bundle_id !== null &&
        caseKeys.has(this.getCodingJobBundleUnitCaseKey(unit))
    );
    const bundleTargets = this.getCodingJobBundleTargets(
      bundledUnits,
      variableBundleById
    );
    if (bundleTargets.length === 0) {
      return new Map();
    }
    const manualUnitByResponseId = new Map(
      contextBundledUnits.map(unit => [unit.response_id, unit])
    );
    const responses = await this.responseRepository
      .createQueryBuilder('response')
      .leftJoinAndSelect('response.unit', 'unit')
      .leftJoinAndSelect('unit.booklet', 'booklet')
      .leftJoinAndSelect('booklet.person', 'person')
      .leftJoinAndSelect('booklet.bookletinfo', 'bookletinfo')
      .where('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere(`
        (
          person.login,
          person.code,
          COALESCE(person.group, ''),
          COALESCE(bookletinfo.name, ''),
          UPPER(unit.name),
          response.variableid
        ) IN (
          SELECT
            bundle_target.login,
            bundle_target.code,
            bundle_target.person_group,
            bundle_target.booklet_name,
            bundle_target.unit_name,
            bundle_target.variable_id
          FROM jsonb_to_recordset(CAST(:bundleTargets AS jsonb)) AS bundle_target(
            login text,
            code text,
            person_group text,
            booklet_name text,
            unit_name text,
            variable_id text
          )
        )
      `, {
        bundleTargets: JSON.stringify(bundleTargets)
      })
      .getMany();

    const responsesByCaseAndVariable = new Map<string, ResponseEntity[]>();
    responses.forEach(response => {
      const caseKey = this.getCodingJobBundleResponseCaseKey(response);
      if (!caseKeys.has(caseKey)) {
        return;
      }

      const responseKey = `${caseKey}\u0000${getAggregationVariableKey(
        response.unit?.name || '',
        response.variableid
      )}`;
      const candidates = responsesByCaseAndVariable.get(responseKey);
      if (candidates) candidates.push(response);
      else responsesByCaseAndVariable.set(responseKey, [response]);
    });
    responsesByCaseAndVariable.forEach(candidates => {
      if (candidates.length > 1) candidates.sort((a, b) => a.id - b.id);
    });

    const bundleContextByResponseId = new Map<number, CodingJobBundleContext>();
    const configuredBundleIds = new Set(
      codingJobBundles.map(bundle => bundle.variable_bundle_id)
    );

    bundledUnits.forEach(unit => {
      const bundleId = unit.variable_bundle_id;
      if (bundleId === null || !configuredBundleIds.has(bundleId)) {
        return;
      }

      const variableBundle = variableBundleById.get(bundleId);
      if (!variableBundle) {
        return;
      }

      const caseKey = this.getCodingJobBundleUnitCaseKey(unit);
      const contextVariables = (variableBundle.variables || [])
        .map(variable => {
          const candidates = responsesByCaseAndVariable.get(
            `${caseKey}\u0000${getAggregationVariableKey(
              variable.unitName,
              variable.variableId
            )}`
          );
          const response = this.selectBundleResponse(candidates, unit, manualUnitByResponseId);
          const assigned = response && manualUnitByResponseId.get(response.id);
          const manualUnit = assigned?.variable_bundle_id === bundleId ? assigned : undefined;
          const resolvedUnitName = response?.unit?.name || variable.unitName;
          const status = this.getCodingJobBundleVariableStatus(response, manualUnit, unit.aggregated_bundle_response_ids);

          return {
            responseId: response?.id ?? null,
            unitName: resolvedUnitName,
            variableId: variable.variableId,
            variableAnchor:
              variableAnchorMaps.get(resolvedUnitName)?.get(variable.variableId) ||
              variable.variableId,
            variablePage:
              variablePageMaps.get(resolvedUnitName)?.get(variable.variableId) ||
              '0',
            ...status
          };
        });

      bundleContextByResponseId.set(unit.response_id, {
        bundleId,
        bundleName: variableBundle.name,
        caseKey,
        caseOrderingMode:
          (bundleModes.get(bundleId) || globalMode) === 'alternating' ?
            'alternating' :
            'continuous',
        variables: contextVariables
      });
    });

    return bundleContextByResponseId;
  }

  private isComparableDoubleCodingScope(
    currentJob: CodingJob,
    otherJob: CodingJob
  ): boolean {
    if (currentJob.training_id || otherJob.training_id) {
      return currentJob.training_id === otherJob.training_id;
    }

    if (currentJob.job_definition_id || otherJob.job_definition_id) {
      return currentJob.job_definition_id === otherJob.job_definition_id;
    }

    return true;
  }

  async getBulkCodingProgress(
    codingJobIds: number[],
    workspaceId: number
  ): Promise<
    Record<number, Record<string, SaveCodingProgressDto['selectedCode']>>
  > {
    if (codingJobIds.length === 0) {
      return {};
    }

    const codingJobs = await this.codingJobRepository.find({
      where: { id: In(codingJobIds), workspace_id: workspaceId },
      select: { id: true, workspace_id: true }
    });

    if (codingJobs.length !== codingJobIds.length) {
      throw new NotFoundException(
        'One or more coding jobs not found in the workspace'
      );
    }

    const progressMap: Record<
      number,
      Record<string, SaveCodingProgressDto['selectedCode']>
    > = {};

    await Promise.all(
      codingJobs.map(async job => {
        progressMap[job.id] = await this.getCodingProgress(job.id);
      })
    );

    return progressMap;
  }
}
