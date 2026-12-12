import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import {
  Observable, catchError, of, throwError
} from 'rxjs';
import { TestResultPreferences } from './test-result-preferences';
import { SERVER_URL } from '../../../injection-tokens';
import { suppressGlobalHttpErrorContext } from '../../../core/interceptors/http-error-context';

export interface TestResultExportJob {
  jobId: string;
  status: string;
  progress: number;
  exportType: string;
  createdAt: number;
}

@Injectable({
  providedIn: 'root'
})
export class TestResultBackendService {
  private readonly preferences = inject(TestResultPreferences);
  private readonly serverUrl = inject(SERVER_URL);
  private http = inject(HttpClient);

  getExportOptions(workspaceId: number): Observable<{
    testPersons: {
      id: number;
      code: string;
      groupName: string;
      login: string;
    }[];
    groups: string[];
    booklets: string[];
    units: string[];
  }> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/results/export/options`;
    return this.http.get<{
      testPersons: {
        id: number;
        code: string;
        groupName: string;
        login: string;
      }[];
      groups: string[];
      booklets: string[];
      units: string[];
    }>(url, {});
  }

  startExportTestResultsJob(
    workspaceId: number,
    filters?: {
      groupNames?: string[];
      bookletNames?: string[];
      unitNames?: string[];
      personIds?: number[];
      includeLogAnomalies?: boolean;
    }
  ): Observable<{ jobId: string; message: string }> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/results/export/job`;
    return this.http.post<{ jobId: string; message: string }>(
      url,
      filters?.includeLogAnomalies ? { ...filters, logThresholds: this.preferences.logThresholds } : filters || {},
      {}
    );
  }

  startExportTestLogsJob(
    workspaceId: number,
    filters?: {
      groupNames?: string[];
      bookletNames?: string[];
      unitNames?: string[];
      personIds?: number[];
    }
  ): Observable<{ jobId: string; message: string }> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/results/export/logs/job`;
    return this.http.post<{ jobId: string; message: string }>(
      url,
      filters || {},
      {}
    );
  }

  getExportTestResultsJobs(workspaceId: number): Observable<TestResultExportJob[]> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/results/export/jobs`;
    return this.http.get<TestResultExportJob[]>(url, {});
  }

  getExportTestResultsJob(workspaceId: number, jobId: string): Observable<TestResultExportJob | null> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/results/export/jobs/${encodeURIComponent(jobId)}`;
    return this.http.get<TestResultExportJob>(url, { context: suppressGlobalHttpErrorContext() }).pipe(
      catchError(error => (error.status === 404 ? of(null) : throwError(() => error)))
    );
  }

  downloadExportTestResultsJob(
    workspaceId: number,
    jobId: string
  ): Observable<Blob> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/results/export/jobs/${jobId}/download`;
    return this.http.get(url, {
      responseType: 'blob'
    });
  }

  deleteTestResultExportJob(
    workspaceId: number,
    jobId: string
  ): Observable<{ success: boolean; message: string }> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/results/export/jobs/${jobId}`;
    return this.http.delete<{ success: boolean; message: string }>(url, {});
  }

  cancelTestResultExportJob(
    workspaceId: number,
    jobId: string
  ): Observable<{ success: boolean; message: string }> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/results/export/jobs/${jobId}/cancel`;
    return this.http.post<{ success: boolean; message: string }>(url, {}, {});
  }
}
