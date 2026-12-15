import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, catchError, of } from 'rxjs';
import { SERVER_URL } from '../../injection-tokens';
import { suppressGlobalHttpErrorContext } from '../../core/interceptors/http-error-context';
import { ResetCodingPreviewJobStatus, ResetCodingScope } from '../../../../../../api-dto/coding/reset-coding-preview.dto';
import type { RequestBody } from '../../../../../../api-dto/request-contracts';

export const RESET_VERSION_JOB_STATUS_POLL_ERROR = 'Failed to get reset job status';

export interface ResetVersionJobStatus {
  status: 'pending' | 'processing' | 'completed' | 'failed' | 'not_found';
  progress: number;
  result?: {
    affectedResponseCount: number;
    cascadeResetVersions: ('v2' | 'v3')[];
    message: string;
  };
  error?: string;
}

export interface ActiveResetJob {
  hasActiveJob: boolean;
  jobId?: string;
  version?: string;
  progress?: number;
  status?: string;
}

@Injectable({
  providedIn: 'root'
})
export class CodingVersionService {
  readonly serverUrl = inject(SERVER_URL);
  private http = inject(HttpClient);

  getResetUnits(workspaceId: number): Observable<string[]> {
    return this.http.get<string[]>(`${this.serverUrl}admin/workspace/${workspaceId}/coding/reset-version/units`,
      { context: suppressGlobalHttpErrorContext() });
  }

  previewReset(workspaceId: number, scope: ResetCodingScope, dialog?: RequestBody<'WorkspaceCodingVersionController_previewReset'>['dialog']): Observable<{ jobId: string }> {
    return this.http.post<{ jobId: string }>(`${this.serverUrl}admin/workspace/${workspaceId}/coding/reset-version/preview`, { ...scope, dialog }, { context: suppressGlobalHttpErrorContext() });
  }

  getResetPreview(workspaceId: number, jobId: string): Observable<ResetCodingPreviewJobStatus> {
    return this.http.get<ResetCodingPreviewJobStatus>(`${this.serverUrl}admin/workspace/${workspaceId}/coding/reset-version/preview/${jobId}`,
      { context: suppressGlobalHttpErrorContext() });
  }

  resetCodingVersion(
    workspaceId: number,
    version: 'v1' | 'v2' | 'v3',
    unitFilters?: string[],
    variableFilters?: string[]
  ): Observable<{ jobId: string; message: string }> {
    return this.http
      .post<{ jobId: string; message: string }>(
        `${this.serverUrl}admin/workspace/${workspaceId}/coding/reset-version`,
        {
          version,
          unitFilters: unitFilters || [],
          variableFilters: variableFilters || []
        }
      );
  }

  getResetVersionJobStatus(
    workspaceId: number,
    jobId: string
  ): Observable<ResetVersionJobStatus> {
    return this.http
      .get<ResetVersionJobStatus>(
        `${this.serverUrl}admin/workspace/${workspaceId}/coding/reset-version/job/${jobId}`,
        { context: suppressGlobalHttpErrorContext() }
      )
      .pipe(
        catchError(() => of({
          status: 'failed' as const,
          progress: 0,
          error: RESET_VERSION_JOB_STATUS_POLL_ERROR
        }))
      );
  }

  getActiveResetVersionJob(
    workspaceId: number
  ): Observable<ActiveResetJob> {
    return this.http
      .get<ActiveResetJob>(
        `${this.serverUrl}admin/workspace/${workspaceId}/coding/reset-version/active`,
        { context: suppressGlobalHttpErrorContext() }
      )
      .pipe(
        catchError(() => of({ hasActiveJob: false }))
      );
  }
}
