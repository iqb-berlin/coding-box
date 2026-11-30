import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import {
  forkJoin, Observable, of
} from 'rxjs';
import {
  map, switchMap, tap
} from 'rxjs/operators';
import { prepareBrowserDownload } from '../../shared/utils/browser-download';
import { SERVER_URL } from '../../injection-tokens';
import { ValidationTaskStateService } from '../../shared/services/validation/validation-task-state.service';
import type {
  DistributedCodingJobsResponse,
  JobDefinitionDistributionPreviewResponse
} from './distributed-coding.service';
import type {
  CodingJobFreshnessImpactDto,
  JobDefinitionRefreshApplyResultDto,
  JobDefinitionRefreshPreviewDto
} from '../../../../../../api-dto/coding/job-refresh.dto';
import type { ManualCodeAvailabilityValidationDto } from '../../../../../../api-dto/coding/manual-code-availability.dto';
import type { PsychometricDomainCandidatesDto } from '../../../../../../api-dto/coding/psychometric-discrimination.dto';
import type { ReplayCodingSessionDto } from '../../../../../../api-dto/coding/replay-coding-session.dto';
import type {
  BackgroundExportRequest,
  ExportJobStatusResponseDto,
  ItemDatasetOptionsDto,
  ItemMatrixDiagnosticsArchiveEntryDto,
  ItemMatrixExportDiagnosticsDto
} from '../../../../../../api-dto/coding/export-request.dto';
import {
  CodingJob,
  DistributionVariableUsageByStatus,
  JobDefinitionCoderConfig,
  Variable,
  VariableBundle
} from '../models/coding-job.model';
import type { BundleContext } from '../../replay/services/units-replay.service';
import { suppressGlobalHttpErrorContext } from '../../core/interceptors/http-error-context';
import { withReplayAttemptHeader } from '../../replay/utils/replay-request-correlation';

export interface CodingJobUnitDto {
  responseId: number;
  unitName: string;
  unitAlias: string | null;
  variableId: string;
  variableAnchor: string;
  variablePage: string;
  bookletName: string;
  personLogin: string;
  personCode: string;
  personGroup: string;
  variableBundleId: number | null;
  bundleContext: BundleContext | null;
  isDoubleCoded: boolean;
  otherCoders: string[];
}

export type CodingExportConfig = BackgroundExportRequest & {
  userId?: number;
};

export interface CodingExportEstimate {
  exportType: 'by-variable' | 'by-variable-compact';
  unitVariableCount: number;
  worksheetLimit: number | null;
  exceedsWorksheetLimit: boolean;
}

export interface IncompleteItemMatrixDownload {
  blob: Blob;
  fileName?: string;
}

export function getDownloadFileName(
  contentDisposition: string | null
): string | undefined {
  if (!contentDisposition) {
    return undefined;
  }

  const encodedMatch = contentDisposition.match(
    /filename\*\s*=\s*UTF-8''([^;]+)/i
  );
  const quotedMatch = contentDisposition.match(/filename\s*=\s*"([^"]+)"/i);
  const plainMatch = contentDisposition.match(/filename\s*=\s*([^;]+)/i);
  const rawFileName = encodedMatch?.[1] || quotedMatch?.[1] || plainMatch?.[1];
  if (!rawFileName) {
    return undefined;
  }

  let decodedFileName = rawFileName.trim().replace(/^"|"$/g, '');
  if (encodedMatch) {
    try {
      decodedFileName = decodeURIComponent(decodedFileName);
    } catch {
      return undefined;
    }
  }

  const safeFileName = decodedFileName.split(/[\\/]/).pop()?.trim();
  return safeFileName && !/[\r\n]/.test(safeFileName) ? safeFileName : undefined;
}

interface JobDefinitionApiResponse {
  creatorUserId?: number | null;
  id?: number;
  name?: string;
  description?: string | null;
  status?: 'draft' | 'pending_review' | 'approved';
  assigned_variables?: import('../models/coding-job.model').Variable[];
  assigned_variable_bundles?: import('../models/coding-job.model').VariableBundle[];
  assigned_coders?: number[];
  assigned_coder_configs?: JobDefinitionCoderConfig[];
  assignedCoderConfigs?: JobDefinitionCoderConfig[];
  distribution_snapshots?: JobDefinitionDistributionSnapshot[];
  distributionSnapshots?: JobDefinitionDistributionSnapshot[];
  missings_profile_id?: number | null;
  missingsProfileId?: number | null;
  distribution_seed?: string;
  distributionSeed?: string;
  planned_variable_usage?: Record<string, number>;
  plannedVariableUsage?: Record<string, number>;
  planned_variable_usage_by_status?: Record<
    string,
    DistributionVariableUsageByStatus
  >;
  plannedVariableUsageByStatus?: Record<
    string,
    DistributionVariableUsageByStatus
  >;
  duration_seconds?: number;
  max_coding_cases?: number | null;
  double_coding_absolute?: number;
  double_coding_percentage?: number;
  case_ordering_mode?: 'continuous' | 'alternating';
  show_score?: boolean;
  allow_comments?: boolean;
  suppress_general_instructions?: boolean;
  showScore?: boolean;
  allowComments?: boolean;
  suppressGeneralInstructions?: boolean;
  createdJobsCount?: number;
  created_jobs_count?: number;
  blockingCreatedJobsCount?: number;
  blocking_created_jobs_count?: number;
  openCreatedJobsCount?: number;
  open_created_jobs_count?: number;
  created_at?: Date;
  updated_at?: Date;
}

export interface JobDefinitionDistributionSnapshot {
  version: 1;
  source: 'initial_creation' | 'refresh';
  createdAt: string;
  distributionSeed: string;
  selectedVariables: Variable[];
  selectedVariableBundles: Array<{
    id: number;
    name: string;
    variables?: Variable[];
    sampleCount?: number;
    caseOrderingMode?: 'continuous' | 'alternating';
  }>;
  selectedCoders: { coderId: number; capacityPercent: number }[];
  settings: {
    maxCodingCases?: number | null;
    doubleCodingAbsolute?: number;
    doubleCodingPercentage?: number;
    caseOrderingMode?: 'continuous' | 'alternating';
  };
  distributionByCoderId: Record<string, Record<string, number>>;
  doubleCodingInfo: Record<
    string,
    {
      totalCases: number;
      distinctCases?: number;
      codingTasksTotal?: number;
      doubleCodedCases: number;
      singleCodedCasesAssigned: number;
      doubleCodedCasesPerCoderId: Record<string, number>;
    }
  >;
  aggregationInfo: Record<
    string,
    { uniqueCases: number; totalResponses: number }
  >;
  matchingFlags: string[];
  pairDistribution: Record<string, number>;
  tasksPerCoder: Record<string, number>;
  coderWeights: Record<string, number>;
  jobs: Array<{
    itemKey?: string;
    coderId: number;
    variable: { unitName: string; variableId: string };
    jobId: number;
    caseCount: number;
  }>;
  refreshPreview?: JobDefinitionRefreshPreviewDto;
}

export interface JobDefinition {
  creatorUserId?: number | null;
  id?: number;
  name?: string;
  description?: string | null;
  status?: 'draft' | 'pending_review' | 'approved';
  assignedVariables?: import('../models/coding-job.model').Variable[];
  assignedVariableBundles?: import('../models/coding-job.model').VariableBundle[];
  assignedCoders?: number[];
  assignedCoderConfigs?: JobDefinitionCoderConfig[];
  distributionSnapshots?: JobDefinitionDistributionSnapshot[];
  missingsProfileId?: number | null;
  distributionSeed?: string;
  plannedVariableUsage?: Record<string, number>;
  plannedVariableUsageByStatus?: Record<
    string,
    DistributionVariableUsageByStatus
  >;
  durationSeconds?: number;
  maxCodingCases?: number | null;
  doubleCodingAbsolute?: number;
  doubleCodingPercentage?: number;
  caseOrderingMode?: 'continuous' | 'alternating';
  showScore?: boolean;
  allowComments?: boolean;
  suppressGeneralInstructions?: boolean;
  createdJobsCount?: number;
  blockingCreatedJobsCount?: number;
  createdAt?: Date;
  updatedAt?: Date;
}

interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
}

export interface CodingJobListOptions {
  background?: boolean;
  assignedTo?: 'me';
  scope?: 'all' | 'training' | 'productive';
  status?: string;
  excludeStatus?: string;
  coderId?: number;
  jobName?: string;
  trainingId?: number | 'none';
  includeIssueSummary?: boolean;
  sortBy?: 'name' | 'description' | 'status' | 'createdAt' | 'updatedAt';
  sortDirection?: 'asc' | 'desc';
}

export interface TransferCodingCasesResponse {
  sourceCoderId: number;
  targetCoderId: number;
  affectedJobs: number;
  updatedAssignments: number;
  removedDuplicateAssignments: number;
  transferredCases: number;
}

export interface ApplyCodingResultsOptions {
  overwriteExisting?: boolean;
}

export interface ApplyCodingResultsResponse {
  success: boolean;
  updatedResponsesCount: number;
  skippedReviewCount: number;
  skippedAlreadyCodedCount: number;
  overwrittenExistingCount: number;
  messageKey: string;
  messageParams?: Record<string, unknown>;
}

export interface BulkApplyCodingResultsResponse {
  success: boolean;
  jobsProcessed: number;
  totalUpdatedResponses: number;
  totalSkippedReview: number;
  totalSkippedAlreadyCoded: number;
  totalOverwrittenExisting: number;
  message: string;
  results: Array<{
    jobId: number;
    jobName: string;
    hasIssues: boolean;
    skipped: boolean;
    skippedReason?: 'training-job' | 'not-completed' | 'freshness-stale';
    result?: {
      success: boolean;
      updatedResponsesCount: number;
      skippedReviewCount: number;
      skippedAlreadyCodedCount: number;
      overwrittenExistingCount: number;
      message: string;
    };
  }>;
}

export interface ManualCodingScopeSummary {
  manualVariableCount: number;
  manualResponseCount: number;
  coveredSourceVariableCount: number;
  coveredSourceResponseCount: number;
  coveredSourceVariables: Array<{
    unitName: string;
    variableId: string;
    responseCount: number;
    derivedVariableIds: string[];
  }>;
}

@Injectable({
  providedIn: 'root'
})
export class CodingJobBackendService {
  private readonly serverUrl = inject(SERVER_URL);
  private http = inject(HttpClient);
  private validationTaskStateService = inject(ValidationTaskStateService);

  private getAuthHeader(authToken?: string) {
    return { Authorization: `Bearer ${authToken || localStorage.getItem('auth_token')}` };
  }

  private get authHeader(): Record<string, string> {
    return this.getAuthHeader();
  }

  private getFetchAuthHeader(authToken?: string): Record<string, string> {
    return this.getAuthHeader(authToken);
  }

  getVariableBundles(workspaceId: number): Observable<VariableBundle[]> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/variable-bundle`;
    const limit = 100;
    const getPage = (
      page: number
    ): Observable<PaginatedResponse<VariableBundle>> => this.http.get<PaginatedResponse<VariableBundle>>(url, {
      headers: this.authHeader,
      params: new HttpParams()
        .set('page', page.toString())
        .set('limit', limit.toString())
    });

    return getPage(1).pipe(
      switchMap(firstPage => {
        const pageCount = Math.ceil(
          (firstPage.total || firstPage.data.length) / limit
        );
        if (pageCount <= 1) {
          return of(firstPage.data);
        }

        const remainingPages = Array.from(
          { length: pageCount - 1 },
          (_value, index) => getPage(index + 2)
        );

        return forkJoin(remainingPages).pipe(
          map(pages => [
            ...firstPage.data,
            ...pages.flatMap(page => page.data)
          ])
        );
      })
    );
  }

  private mapApiCodingJob(job: unknown): CodingJob {
    if (!job) {
      return job as CodingJob;
    }

    const apiJob = job as Record<string, unknown>;
    const distributionSeed =
      apiJob.distributionSeed ?? apiJob.distribution_seed;

    const mapped: Partial<CodingJob> = {
      ...apiJob,
      assignedCoders: (apiJob.assignedCoders ??
        apiJob.assigned_coders ??
        []) as number[],
      assignedCoderConfigs: (apiJob.assignedCoderConfigs ??
        apiJob.assigned_coder_configs ??
        []) as JobDefinitionCoderConfig[],
      distributionSeed:
        typeof distributionSeed === 'string' ? distributionSeed : undefined,
      assignedVariables: (apiJob.assignedVariables ??
        apiJob.assigned_variables ??
        apiJob.variables ??
        []) as Variable[],
      variables: (apiJob.variables ??
        apiJob.assigned_variables ??
        apiJob.assignedVariables ??
        []) as Variable[],
      assignedVariableBundles: (apiJob.assignedVariableBundles ??
        apiJob.assigned_variable_bundles ??
        apiJob.variableBundles ??
        apiJob.variable_bundles ??
        []) as VariableBundle[],
      variableBundles: (apiJob.variableBundles ??
        apiJob.variable_bundles ??
        apiJob.assigned_variable_bundles ??
        apiJob.assignedVariableBundles ??
        []) as VariableBundle[],
      progress: (apiJob.progress ?? 0) as number,
      codedUnits: (apiJob.codedUnits ??
        apiJob.coded_units ??
        apiJob.coded ??
        0) as number,
      totalUnits: (apiJob.totalUnits ??
        apiJob.total_units ??
        apiJob.total ??
        0) as number,
      openUnits: (apiJob.openUnits ??
        apiJob.open_units ??
        apiJob.open ??
        0) as number,
      aggregationEnabled: (apiJob.aggregationEnabled ??
        apiJob.aggregation_enabled) as boolean | undefined,
      aggregationThreshold: (apiJob.aggregationThreshold ??
        apiJob.aggregation_threshold) as number | null | undefined,
      responseMatchingFlags: (apiJob.responseMatchingFlags ??
        apiJob.response_matching_flags) as string[] | null | undefined,
      aggregationSettingsVersion: (apiJob.aggregationSettingsVersion ??
        apiJob.aggregation_settings_version) as number | null | undefined,
      freshnessStatus: (apiJob.freshnessStatus ??
        apiJob.freshness_status) as CodingJob['freshnessStatus'],
      freshnessReason: (apiJob.freshnessReason ?? apiJob.freshness_reason) as
        string | null | undefined,
      freshnessUpdatedAt: (apiJob.freshnessUpdatedAt ??
        apiJob.freshness_updated_at) as string | Date | null | undefined,
      freshnessAffectedUnits: (apiJob.freshnessAffectedUnits ??
        apiJob.freshness_affected_units) as number | undefined,
      freshnessAffectedResponses: (apiJob.freshnessAffectedResponses ??
        apiJob.freshness_affected_responses) as number | undefined,
      hasIssues: apiJob.hasIssues as boolean | undefined,
      issueSummary: apiJob.issueSummary as CodingJob['issueSummary'],
      showScore: (apiJob.showScore ?? apiJob.show_score) as boolean | undefined,
      allowComments: (apiJob.allowComments ?? apiJob.allow_comments) as
        boolean | undefined,
      suppressGeneralInstructions: (apiJob.suppressGeneralInstructions ??
        apiJob.suppress_general_instructions) as boolean | undefined,
      jobDefinitionId: (apiJob.jobDefinitionId ?? apiJob.job_definition_id) as
        number | undefined,
      created_at: (apiJob.created_at ?? apiJob.createdAt) as Date,
      updated_at: (apiJob.updated_at ?? apiJob.updatedAt) as Date,
      workspace_id: (apiJob.workspace_id ?? apiJob.workspaceId) as number
    };

    return mapped as CodingJob;
  }

  getCodingJobs(
    workspaceId: number,
    page?: number,
    limit?: number,
    options: CodingJobListOptions = {}
  ): Observable<PaginatedResponse<CodingJob>> {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job`;
    let params = new HttpParams();

    if (page !== undefined) {
      params = params.set('page', page.toString());
    }

    if (limit !== undefined) {
      params = params.set('limit', limit.toString());
    }

    if (options.assignedTo) {
      params = params.set('assignedTo', options.assignedTo);
    }
    if (options.scope && options.scope !== 'all') {
      params = params.set('scope', options.scope);
    }
    if (options.status) {
      params = params.set('status', options.status);
    }
    if (options.excludeStatus) {
      params = params.set('excludeStatus', options.excludeStatus);
    }
    if (options.coderId !== undefined && options.coderId !== null) {
      params = params.set('coderId', options.coderId.toString());
    }
    if (options.jobName) {
      params = params.set('jobName', options.jobName);
    }
    if (options.sortBy) {
      params = params.set('sortBy', options.sortBy);
    }
    if (options.sortDirection) {
      params = params.set('sortDirection', options.sortDirection);
    }
    if (options.trainingId !== undefined && options.trainingId !== null) {
      params = params.set('trainingId', options.trainingId.toString());
    }
    if (options.includeIssueSummary !== undefined) {
      params = params.set('includeIssueSummary', options.includeIssueSummary.toString());
    }

    return this.http
      .get<PaginatedResponse<unknown>>(url, {
        params,
        context: options.background ? suppressGlobalHttpErrorContext() : undefined,
        headers: this.authHeader
      })
      .pipe(
        map(response => ({
          ...response,
          data: (response.data || []).map((j: unknown) => this.mapApiCodingJob(j))
        }))
      );
  }

  getCodingJob(
    workspaceId: number,
    codingJobId: number,
    authToken?: string
  ): Observable<CodingJob> {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/${codingJobId}`;
    return this.http
      .get<unknown>(url, { headers: this.getAuthHeader(authToken) })
      .pipe(map(job => this.mapApiCodingJob(job)));
  }

  createCodingJob(
    workspaceId: number,
    codingJob: Omit<CodingJob, 'id' | 'createdAt' | 'updatedAt'>,
    creationRequestId?: string
  ): Observable<CodingJob> {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job`;
    return this.http.post<CodingJob>(url, creationRequestId ? { ...codingJob, creationRequestId } : codingJob, {
      headers: this.authHeader,
      ...(creationRequestId ? { context: suppressGlobalHttpErrorContext() } : {})
    });
  }

  updateCodingJob(
    workspaceId: number,
    codingJobId: number,
    codingJob: Partial<Omit<CodingJob, 'id' | 'createdAt' | 'updatedAt'>>,
    authToken?: string
  ): Observable<CodingJob> {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/${codingJobId}`;
    return this.http.put<CodingJob>(url, codingJob, {
      headers: this.getAuthHeader(authToken)
    });
  }

  updateCodingJobStatus(
    workspaceId: number,
    codingJobId: number,
    status: 'active' | 'paused' | 'completed',
    authToken?: string
  ): Observable<CodingJob> {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/${codingJobId}/status`;
    return this.http.put<CodingJob>(url, { status }, { headers: this.getAuthHeader(authToken) });
  }

  updateCodingJobComment(
    workspaceId: number,
    codingJobId: number,
    comment: string,
    authToken?: string
  ): Observable<CodingJob> {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/${codingJobId}/comment`;
    return this.http.put<CodingJob>(url, { comment }, { headers: this.getAuthHeader(authToken) });
  }

  deleteCodingJobs(workspaceId: number, ids: number[]): Observable<{ success: boolean }> {
    return this.http.post<{ success: boolean }>(`${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/bulk-delete`, { ids }, { headers: this.authHeader });
  }

  deleteCodingJob(
    workspaceId: number,
    codingJobId: number
  ): Observable<{ success: boolean }> {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/${codingJobId}`;
    return this.http.delete<{ success: boolean }>(url, {
      headers: this.authHeader
    });
  }

  transferCodingCases(
    workspaceId: number,
    sourceCoderId: number,
    targetCoderId: number
  ): Observable<TransferCodingCasesResponse> {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/transfer-cases`;
    return this.http.post<TransferCodingCasesResponse>(
      url,
      { sourceCoderId, targetCoderId },
      { headers: this.authHeader }
    );
  }

  startCodingJob(
    workspaceId: number,
    codingJobId: number
  ): Observable<{ total: number; firstReplayUrl: string }> {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/${codingJobId}/start`;
    return this.http.post<{ total: number; firstReplayUrl: string }>(
      url,
      {},
      { headers: this.authHeader }
    );
  }

  pauseCodingJob(
    workspaceId: number,
    codingJobId: number,
    authToken?: string
  ): Observable<CodingJob> {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/${codingJobId}/pause`;
    return this.http.post<CodingJob>(
      url,
      {},
      {
        headers: this.getAuthHeader(authToken)
      }
    );
  }

  resumeCodingJob(
    workspaceId: number,
    codingJobId: number,
    authToken?: string
  ): Observable<CodingJob> {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/${codingJobId}/resume`;
    return this.http.post<CodingJob>(
      url,
      {},
      {
        headers: this.getAuthHeader(authToken)
      }
    );
  }

  submitCodingJob(
    workspaceId: number,
    codingJobId: number,
    authToken?: string
  ): Observable<CodingJob> {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/${codingJobId}/submit`;
    return this.http.post<CodingJob>(
      url,
      {},
      {
        headers: this.getAuthHeader(authToken)
      }
    );
  }

  prepareCodingJobReview(
    workspaceId: number,
    codingJobId: number
  ): Observable<{ total: number; firstReplayUrl: string }> {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/${codingJobId}/review`;
    return this.http.get<{ total: number; firstReplayUrl: string }>(url, {
      headers: this.authHeader
    });
  }

  submitCodingJobForReview(
    workspaceId: number,
    codingJobId: number
  ): Observable<CodingJob> {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/${codingJobId}/submit-review`;
    return this.http
      .post<unknown>(url, {}, { headers: this.authHeader })
      .pipe(map(job => this.mapApiCodingJob(job)));
  }

  getCodingIncompleteVariables(
    workspaceId: number,
    unitName?: string,
    trainingRequired?: boolean,
    includeDeriveErrorOnly?: boolean,
    excludeJobDefinitionId?: number
  ): Observable<
    {
      unitName: string;
      variableId: string;
      responseCount: number;
      deriveErrorResponseCount: number;
      casesInJobs: number;
      availableCases: number;
      uniqueCasesAfterAggregation: number;
      availableCasesWithDeriveError?: number;
      uniqueCasesAfterAggregationWithDeriveError?: number;
      isDerived: boolean;
      coderTrainingRequired?: boolean;
    }[]
  > {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/incomplete-variables`;
    let params = new HttpParams();
    if (unitName) {
      params = params.set('unitName', unitName);
    }
    if (trainingRequired !== undefined) {
      params = params.set('trainingRequired', trainingRequired.toString());
    }
    if (includeDeriveErrorOnly !== undefined) {
      params = params.set(
        'includeDeriveErrorOnly',
        includeDeriveErrorOnly.toString()
      );
    }
    if (excludeJobDefinitionId !== undefined) {
      params = params.set(
        'excludeJobDefinitionId',
        excludeJobDefinitionId.toString()
      );
    }
    params = params.set('_t', Date.now().toString());
    return this.http.get<
      {
        unitName: string;
        variableId: string;
        responseCount: number;
        deriveErrorResponseCount: number;
        casesInJobs: number;
        availableCases: number;
        uniqueCasesAfterAggregation: number;
        availableCasesWithDeriveError?: number;
        uniqueCasesAfterAggregationWithDeriveError?: number;
        isDerived: boolean;
        coderTrainingRequired?: boolean;
      }[]
    >(url, { params, headers: this.authHeader });
  }

  getManualCodingScopeSummary(
    workspaceId: number,
    unitName?: string,
    trainingRequired?: boolean
  ): Observable<ManualCodingScopeSummary> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/incomplete-variables/scope-summary`;
    let params = new HttpParams();
    if (unitName) {
      params = params.set('unitName', unitName);
    }
    if (trainingRequired !== undefined) {
      params = params.set('trainingRequired', trainingRequired.toString());
    }
    params = params.set('_t', Date.now().toString());
    return this.http.get<ManualCodingScopeSummary>(url, {
      params,
      headers: this.authHeader
    });
  }

  getManualCodeAvailabilityWarnings(
    workspaceId: number,
    unitName?: string,
    trainingRequired?: boolean
  ): Observable<ManualCodeAvailabilityValidationDto> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/incomplete-variables/code-availability`;
    let params = new HttpParams();
    if (unitName) {
      params = params.set('unitName', unitName);
    }
    if (trainingRequired !== undefined) {
      params = params.set('trainingRequired', trainingRequired.toString());
    }
    params = params.set('_t', Date.now().toString());
    return this.http.get<ManualCodeAvailabilityValidationDto>(url, {
      params,
      headers: this.authHeader
    });
  }

  getAppliedResultsCount(
    workspaceId: number,
    incompleteVariables: { unitName: string; variableId: string }[]
  ): Observable<number> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/applied-results-count`;
    return this.http.post<number>(
      url,
      { incompleteVariables },
      { headers: this.authHeader }
    );
  }

  triggerResponseAnalysis(
    workspaceId: number,
    threshold?: number
  ): Observable<void> {
    return this.http.post<void>(
      `${this.serverUrl}admin/workspace/${workspaceId}/coding/response-analysis`,
      threshold === undefined ? {} : { threshold },
      { headers: this.authHeader }
    );
  }

  saveCodingProgress(
    workspaceId: number,
    codingJobId: number,
    progressData: {
      testPerson: string;
      unitId: string;
      variableId: string;
      selectedCode: {
        id: number;
        code: string;
        label: string;
        [key: string]: unknown;
      } | null;
      isOpen?: boolean;
      notes?: string;
      issueReview?: boolean;
    },
    authToken?: string
  ): Observable<CodingJob> {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/${codingJobId}/progress`;
    return this.http.post<CodingJob>(url, progressData, {
      headers: this.getAuthHeader(authToken)
    });
  }

  updateCodingJobKeepalive(
    workspaceId: number,
    codingJobId: number,
    status: 'active' | 'paused' | 'completed',
    authToken?: string
  ): void {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/${codingJobId}/status`;
    fetch(url, {
      method: 'PUT',
      keepalive: true,
      headers: {
        ...this.getFetchAuthHeader(authToken),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ status })
    }).catch(() => undefined);
  }

  pauseCodingJobKeepalive(
    workspaceId: number,
    codingJobId: number,
    authToken?: string
  ): void {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/${codingJobId}/pause`;
    fetch(url, {
      method: 'POST',
      keepalive: true,
      headers: this.getFetchAuthHeader(authToken)
    }).catch(() => undefined);
  }

  saveCodingNotes(
    workspaceId: number,
    codingJobId: number,
    notesData: {
      testPerson: string;
      unitId: string;
      variableId: string;
      notes?: string;
      issueReview?: boolean;
    },
    authToken?: string
  ): Observable<CodingJob> {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/${codingJobId}/notes`;
    return this.http.post<CodingJob>(url, notesData, {
      headers: this.getAuthHeader(authToken)
    });
  }

  restartCodingJobWithOpenUnits(
    workspaceId: number,
    codingJobId: number
  ): Observable<CodingJob> {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/${codingJobId}/restart-open-units`;
    return this.http.post<CodingJob>(url, {}, { headers: this.authHeader });
  }

  getCodingProgress(
    workspaceId: number,
    codingJobId: number,
    authToken?: string
  ): Observable<Record<string, unknown>> {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/${codingJobId}/progress`;
    return this.http.get<Record<string, unknown>>(url, {
      headers: this.getAuthHeader(authToken)
    });
  }

  getBulkCodingProgress(
    workspaceId: number,
    jobIds: number[]
  ): Observable<Record<number, Record<string, unknown>>> {
    const jobIdsParam = jobIds.join(',');
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/progress/bulk?jobIds=${jobIdsParam}`;
    return this.http.get<Record<number, Record<string, unknown>>>(url, {
      headers: this.authHeader
    });
  }

  getCodingNotes(
    workspaceId: number,
    codingJobId: number,
    authToken?: string
  ): Observable<Record<string, string> | null> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding-job/${codingJobId}/notes`;
    return this.http.get<Record<string, string> | null>(url, {
      headers: this.getAuthHeader(authToken)
    });
  }

  getCodingJobUnits(
    workspaceId: number,
    codingJobId: number,
    authToken?: string,
    onlyOpen: boolean = false,
    replayAttemptId?: string
  ): Observable<CodingJobUnitDto[]> {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/${codingJobId}/units`;
    let params = new HttpParams();
    if (onlyOpen) {
      params = params.set('onlyOpen', 'true');
    }
    return this.http.get<CodingJobUnitDto[]>(url, {
      headers: withReplayAttemptHeader(
        this.getAuthHeader(authToken),
        replayAttemptId
      ),
      params
    });
  }

  getReplayCodingSession(
    workspaceId: number,
    codingJobId: number,
    authToken?: string,
    onlyOpen: boolean = false,
    replayAttemptId?: string
  ): Observable<ReplayCodingSessionDto> {
    const url = `${this.serverUrl}wsg-admin/workspace/${workspaceId}/coding-job/${codingJobId}/replay-session`;
    const params = new HttpParams().set('onlyOpen', String(onlyOpen));
    return this.http.get<ReplayCodingSessionDto>(url, {
      headers: withReplayAttemptHeader(
        this.getAuthHeader(authToken),
        replayAttemptId
      ),
      params,
      context: suppressGlobalHttpErrorContext()
    });
  }

  applyCodingResults(
    workspaceId: number,
    codingJobId: number,
    options: ApplyCodingResultsOptions = {}
  ): Observable<ApplyCodingResultsResponse> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/jobs/${codingJobId}/apply-results`;
    return this.http
      .post<ApplyCodingResultsResponse>(url, options, {
        headers: this.authHeader
      })
      .pipe(
        tap(result => {
          if (result.success) {
            this.validationTaskStateService.invalidateWorkspace(workspaceId);
          }
        })
      );
  }

  bulkApplyCodingResults(
    workspaceId: number
  ): Observable<BulkApplyCodingResultsResponse> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/jobs/bulk-apply-results`;
    return this.http
      .post<BulkApplyCodingResultsResponse>(
        url,
        {},
        { headers: this.authHeader }
      )
      .pipe(
        tap(result => {
          if (result.success && result.totalUpdatedResponses > 0) {
            this.validationTaskStateService.invalidateWorkspace(workspaceId);
          }
        })
      );
  }

  getCodingJobFreshnessImpact(
    workspaceId: number,
    codingJobId: number
  ): Observable<CodingJobFreshnessImpactDto> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/jobs/${codingJobId}/freshness-impact`;
    return this.http.get<CodingJobFreshnessImpactDto>(url, {
      headers: this.authHeader
    });
  }

  createJobDefinition(
    workspaceId: number,
    jobDefinition: Omit<JobDefinition, 'id'>
  ): Observable<JobDefinition> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/job-definitions`;
    return this.http.post<JobDefinition>(url, jobDefinition, {
      headers: this.authHeader
    });
  }

  updateJobDefinition(
    workspaceId: number,
    jobDefinitionId: number,
    jobDefinition: Partial<JobDefinition>
  ): Observable<JobDefinition> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/job-definitions/${jobDefinitionId}`;
    return this.http.put<JobDefinition>(url, jobDefinition, {
      headers: this.authHeader
    });
  }

  approveJobDefinition(
    workspaceId: number,
    jobDefinitionId: number,
    status: 'pending_review' | 'approved'
  ): Observable<JobDefinition> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/job-definitions/${jobDefinitionId}/approve`;
    return this.http.put<JobDefinition>(
      url,
      { status },
      { headers: this.authHeader }
    );
  }

  getJobDefinitions(
    workspaceId: number,
    options: { includePlannedUsage?: boolean } = {}
  ): Observable<JobDefinition[]> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/job-definitions`;
    const params = options.includePlannedUsage ?
      new HttpParams().set('includePlannedUsage', 'true') :
      undefined;
    return this.http
      .get<JobDefinitionApiResponse[]>(url, {
        headers: this.authHeader,
        params
      })
      .pipe(
        map((definitions: JobDefinitionApiResponse[]) => definitions.map(def => ({
          id: def.id,
          creatorUserId: def.creatorUserId ?? null,
          name: def.name,
          description: def.description,
          status: def.status,
          assignedVariables: def.assigned_variables,
          assignedVariableBundles: def.assigned_variable_bundles,
          assignedCoders: def.assigned_coders,
          assignedCoderConfigs:
              def.assignedCoderConfigs ?? def.assigned_coder_configs,
          distributionSnapshots:
              def.distributionSnapshots ?? def.distribution_snapshots,
          missingsProfileId: def.missingsProfileId ?? def.missings_profile_id,
          distributionSeed: def.distributionSeed ?? def.distribution_seed,
          plannedVariableUsage:
              def.plannedVariableUsage ?? def.planned_variable_usage,
          plannedVariableUsageByStatus:
              def.plannedVariableUsageByStatus ??
              def.planned_variable_usage_by_status,
          durationSeconds: def.duration_seconds,
          maxCodingCases: def.max_coding_cases,
          doubleCodingAbsolute: def.double_coding_absolute,
          doubleCodingPercentage: def.double_coding_percentage,
          caseOrderingMode: def.case_ordering_mode,
          showScore: def.showScore ?? def.show_score,
          allowComments: def.allowComments ?? def.allow_comments,
          suppressGeneralInstructions:
              def.suppressGeneralInstructions ??
              def.suppress_general_instructions,
          createdJobsCount: def.createdJobsCount ?? def.created_jobs_count,
          blockingCreatedJobsCount:
              def.blockingCreatedJobsCount ??
              def.blocking_created_jobs_count ??
              def.openCreatedJobsCount ??
              def.open_created_jobs_count,
          createdAt: def.created_at,
          updatedAt: def.updated_at
        }))
        )
      );
  }

  deleteJobDefinition(
    workspaceId: number,
    jobDefinitionId: number
  ): Observable<{ success: boolean; message: string }> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/job-definitions/${jobDefinitionId}`;
    return this.http.delete<{ success: boolean; message: string }>(url, {
      headers: this.authHeader
    });
  }

  createCodingJobFromDefinition(
    workspaceId: number,
    jobDefinitionId: number
  ): Observable<DistributedCodingJobsResponse> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/job-definitions/${jobDefinitionId}/create-job`;
    return this.http.post<DistributedCodingJobsResponse>(
      url,
      {},
      { headers: this.authHeader, context: suppressGlobalHttpErrorContext() }
    );
  }

  previewCodingJobFromDefinition(
    workspaceId: number,
    jobDefinitionId: number
  ): Observable<JobDefinitionDistributionPreviewResponse> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/job-definitions/${jobDefinitionId}/create-job-preview`;
    return this.http.get<JobDefinitionDistributionPreviewResponse>(url, {
      headers: this.authHeader
    });
  }

  exportJobDefinitionDistributionCsv(
    workspaceId: number,
    jobDefinitionId: number
  ): Observable<Blob> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/job-definitions/${jobDefinitionId}/distribution/csv`;
    return this.http.get(url, {
      headers: this.authHeader,
      responseType: 'blob'
    });
  }

  previewJobDefinitionRefresh(
    workspaceId: number,
    jobDefinitionId: number
  ): Observable<JobDefinitionRefreshPreviewDto> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/job-definitions/${jobDefinitionId}/refresh-preview`;
    return this.http.get<JobDefinitionRefreshPreviewDto>(url, {
      headers: this.authHeader
    });
  }

  applyJobDefinitionRefresh(
    workspaceId: number,
    jobDefinitionId: number
  ): Observable<JobDefinitionRefreshApplyResultDto> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/job-definitions/${jobDefinitionId}/refresh-apply`;
    return this.http
      .post<JobDefinitionRefreshApplyResultDto>(
        url,
        {},
        { headers: this.authHeader }
      )
      .pipe(
        tap(result => {
          if (result.success) {
            this.validationTaskStateService.invalidateWorkspace(workspaceId);
          }
        })
      );
  }

  previewJobDefinitionUpdateRefresh(
    workspaceId: number,
    jobDefinitionId: number,
    jobDefinition: Partial<JobDefinition>
  ): Observable<JobDefinitionRefreshPreviewDto> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/job-definitions/${jobDefinitionId}/update-refresh-preview`;
    return this.http.post<JobDefinitionRefreshPreviewDto>(url, jobDefinition, {
      headers: this.authHeader
    });
  }

  applyJobDefinitionUpdateRefresh(
    workspaceId: number,
    jobDefinitionId: number,
    jobDefinition: Partial<JobDefinition>
  ): Observable<JobDefinitionRefreshApplyResultDto> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/job-definitions/${jobDefinitionId}/update-refresh-apply`;
    return this.http
      .post<JobDefinitionRefreshApplyResultDto>(url, jobDefinition, {
        headers: this.authHeader
      })
      .pipe(
        tap(result => {
          if (result.success) {
            this.validationTaskStateService.invalidateWorkspace(workspaceId);
          }
        })
      );
  }

  startExportJob(
    workspaceId: number,
    exportConfig: CodingExportConfig
  ): Observable<{ jobId: string; message: string }> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/export/start`;
    // Ensure serverUrl is set if not provided
    const configWithServerUrl = {
      ...exportConfig,
      serverUrl: exportConfig.serverUrl || window.location.origin
    };
    return this.http.post<{ jobId: string; message: string }>(
      url,
      configWithServerUrl,
      {
        headers: this.authHeader
      }
    );
  }

  getPsychometricDomainCandidates(
    workspaceId: number
  ): Observable<PsychometricDomainCandidatesDto> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/export/psychometric-domain-candidates`;
    return this.http.get<PsychometricDomainCandidatesDto>(url, {
      headers: this.authHeader
    });
  }

  getItemDatasetOptions(
    workspaceId: number
  ): Observable<ItemDatasetOptionsDto> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/export/item-dataset-options`;
    return this.http.get<ItemDatasetOptionsDto>(url, {
      headers: this.authHeader
    });
  }

  estimateExportJob(
    workspaceId: number,
    exportConfig: CodingExportConfig
  ): Observable<CodingExportEstimate> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/export/estimate`;
    return this.http.post<CodingExportEstimate>(url, exportConfig, {
      headers: this.authHeader
    });
  }

  private exportJobUrl(workspaceId: number, jobId: string): string {
    return `${this.serverUrl}admin/workspace/${workspaceId}/coding/export/job/${jobId}`;
  }

  getExportJobStatus(workspaceId: number, jobId: string): Observable<ExportJobStatusResponseDto> {
    return this.http.get<ExportJobStatusResponseDto>(this.exportJobUrl(workspaceId, jobId), { headers: this.authHeader });
  }

  downloadExportFile(workspaceId: number, jobId: string): Observable<Blob> {
    return this.http.get(`${this.exportJobUrl(workspaceId, jobId)}/download`, {
      responseType: 'blob',
      headers: this.authHeader
    });
  }

  prepareResultsCsvDownload(workspaceId: number, jobId: string): Observable<string> {
    return prepareBrowserDownload(this.http, `${this.exportJobUrl(workspaceId, jobId)}/download`);
  }

  listArchivedItemMatrixDiagnostics(workspaceId: number): Observable<ItemMatrixDiagnosticsArchiveEntryDto[]> {
    return this.http.get<ItemMatrixDiagnosticsArchiveEntryDto[]>(
      `${this.serverUrl}admin/workspace/${workspaceId}/coding/export/item-matrix-diagnostics`,
      { headers: this.authHeader }
    );
  }

  getArchivedItemMatrixDiagnostics(workspaceId: number, archiveId: string): Observable<ItemMatrixExportDiagnosticsDto> {
    return this.http.get<ItemMatrixExportDiagnosticsDto>(
      `${this.serverUrl}admin/workspace/${workspaceId}/coding/export/item-matrix-diagnostics/${encodeURIComponent(archiveId)}`,
      { headers: this.authHeader }
    );
  }

  downloadArchivedItemMatrixDiagnostics(workspaceId: number, archiveId: string): Observable<Blob> {
    return this.http.get(
      `${this.serverUrl}admin/workspace/${workspaceId}/coding/export/item-matrix-diagnostics/${encodeURIComponent(archiveId)}/download`,
      { headers: this.authHeader, responseType: 'blob' }
    );
  }

  getItemMatrixExportDiagnostics(
    workspaceId: number,
    jobId: string
  ): Observable<ItemMatrixExportDiagnosticsDto> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/export/job/${jobId}/item-matrix-diagnostics`;
    return this.http.get<ItemMatrixExportDiagnosticsDto>(url, {
      headers: this.authHeader
    });
  }

  downloadIncompleteItemMatrix(
    workspaceId: number,
    jobId: string
  ): Observable<IncompleteItemMatrixDownload> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/coding/export/job/${jobId}/download-incomplete`;
    return this.http.get(url, {
      responseType: 'blob',
      observe: 'response',
      headers: this.authHeader
    }).pipe(
      map(response => ({
        blob: response.body || new Blob(),
        fileName: getDownloadFileName(
          response.headers.get('content-disposition')
        )
      }))
    );
  }

  deleteExportJob(
    workspaceId: number,
    jobId: string
  ): Observable<{ success: boolean; message: string }> {
    return this.http.delete<{ success: boolean; message: string }>(this.exportJobUrl(workspaceId, jobId), {
      headers: this.authHeader
    });
  }

  cancelExportJob(
    workspaceId: number,
    jobId: string
  ): Observable<{ success: boolean; message: string }> {
    return this.http.post<{ success: boolean; message: string }>(
      `${this.exportJobUrl(workspaceId, jobId)}/cancel`,
      {},
      {
        headers: this.authHeader
      }
    );
  }
}
