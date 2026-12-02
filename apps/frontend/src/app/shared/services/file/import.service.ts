import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import {
  catchError, Observable, of, timeout
} from 'rxjs';
import type { RequestBody } from '../../../../../../../api-dto/request-contracts';
import { SERVER_URL } from '../../../injection-tokens';
import { TestGroupsInfoDto } from '../../../../../../../api-dto/files/test-groups-info.dto';
import {
  ImportOptionsDto,
  ImportResultDto as Result,
  TestResultsOverwriteMode
} from '../../../../../../../api-dto/files/import-options.dto';
import { ImportWorkspaceFilesProgressDto } from '../../../../../../../api-dto/files/import-workspace-progress.dto';
import { TestGroupsLoadProgressDto } from '../../../../../../../api-dto/files/test-groups-load-progress.dto';

export { Result };

export type ImportOptions = { [Key in keyof ImportOptionsDto]: boolean };

@Injectable({
  providedIn: 'root'
})
export class ImportService {
  readonly serverUrl = inject(SERVER_URL);
  private http = inject(HttpClient);

  importWorkspaceFiles(
    workspace_id: number,
    testCenterWorkspace: string,
    server: string,
    url: string,
    token: string,
    importOptions: ImportOptions,
    testGroups: string[],
    overwriteExistingLogs: boolean = false,
    overwriteFileIds?: string[],
    importRunId?: string,
    responseOverwriteMode: TestResultsOverwriteMode = 'skip'
  ): Observable<Result> {
    const body: RequestBody<'TestcenterImportRequest'> = {
      testCenterWorkspace: String(testCenterWorkspace),
      server,
      url,
      token,
      options: importOptions,
      testGroups,
      overwriteExistingLogs,
      overwriteFileIds,
      importRunId,
      responseOverwriteMode
    };
    const request = this.http.post<Result>(
      `${this.serverUrl}admin/workspace/${workspace_id}/importWorkspaceFiles`, body
    );
    return importOptions.responses || importOptions.logs ? request.pipe(timeout(180000)) : request;
  }

  getImportWorkspaceFilesProgress(
    workspace_id: number,
    importRunId: string
  ): Observable<ImportWorkspaceFilesProgressDto | null> {
    const params = new HttpParams().set('importRunId', importRunId);
    return this.http
      .get<ImportWorkspaceFilesProgressDto>(
        `${this.serverUrl}admin/workspace/${workspace_id}/importWorkspaceFiles/progress`,
        { params }
      )
      .pipe(timeout(10000), catchError(() => of(null)));
  }

  importTestcenterGroups(
    workspace_id: number,
    testCenterWorkspace: string,
    server: string,
    url: string,
    authToken: string,
    importRunId?: string
  ): Observable<TestGroupsInfoDto[]> {
    const body: RequestBody<'TestcenterGroupsRequest'> = {
      testCenterWorkspace: String(testCenterWorkspace), server, url, token: authToken, importRunId
    };
    return this.http.post<TestGroupsInfoDto[]>(
      `${this.serverUrl}admin/workspace/${workspace_id}/importWorkspaceFiles/testGroups`, body
    );
  }

  getTestGroupsLoadProgress(
    workspace_id: number,
    importRunId: string
  ): Observable<TestGroupsLoadProgressDto | null> {
    const params = new HttpParams().set('importRunId', importRunId);
    return this.http
      .get<TestGroupsLoadProgressDto>(
        `${this.serverUrl}admin/workspace/${workspace_id}/importWorkspaceFiles/testGroups/progress`,
        { params }
      )
      .pipe(catchError(() => of(null)));
  }
}
