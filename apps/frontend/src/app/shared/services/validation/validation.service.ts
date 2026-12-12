import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import {
  catchError,
  Observable,
  of,
  switchMap,
  map,
  forkJoin,
  filter,
  take,
  throwError
} from 'rxjs';
import { pollJobStatus } from '../../utils/poll-job-status';
import {
  InvalidVariableDto,
  VariableValidationSummaryDto
} from '../../../../../../../api-dto/files/variable-validation.dto';
import { TestTakersValidationDto } from '../../../../../../../api-dto/files/testtakers-validation.dto';
import { DuplicateResponsesResultDto } from '../../../../../../../api-dto/files/duplicate-response.dto';
import { SERVER_URL } from '../../../injection-tokens';
import { ValidationTaskDto } from '../../../models/validation-task.dto';
import {
  ResolveDuplicateResponsesRequestDto,
  ResolveDuplicateResponsesResponseDto
} from '../../../models/duplicate-response-selection.dto';

interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
}

interface VariablesValidationResponse
  extends PaginatedResponse<InvalidVariableDto> {
  summary: VariableValidationSummaryDto;
}

@Injectable({
  providedIn: 'root'
})
export class ValidationService {
  readonly serverUrl = inject(SERVER_URL);
  private http = inject(HttpClient);

  validateVariables(
    workspaceId: number,
    page: number = 1,
    limit: number = 10
  ): Observable<VariablesValidationResponse> {
    const params = new HttpParams()
      .set('page', page.toString())
      .set('limit', limit.toString());

    return this.http
      .get<
      VariablesValidationResponse
    >(`${this.serverUrl}admin/workspace/${workspaceId}/files/validate-variables`, { params })
      .pipe(
        catchError(error => throwError(() => error))
      );
  }

  validateVariableTypes(
    workspaceId: number,
    page: number = 1,
    limit: number = 10
  ): Observable<PaginatedResponse<InvalidVariableDto>> {
    const params = new HttpParams()
      .set('page', page.toString())
      .set('limit', limit.toString());

    return this.http
      .get<
      PaginatedResponse<InvalidVariableDto>
    >(`${this.serverUrl}admin/workspace/${workspaceId}/files/validate-variable-types`, { params })
      .pipe(
        catchError(error => throwError(() => error))
      );
  }

  validateResponseStatus(
    workspaceId: number,
    page: number = 1,
    limit: number = 10
  ): Observable<PaginatedResponse<InvalidVariableDto>> {
    const params = new HttpParams()
      .set('page', page.toString())
      .set('limit', limit.toString());

    return this.http
      .get<
      PaginatedResponse<InvalidVariableDto>
    >(`${this.serverUrl}admin/workspace/${workspaceId}/files/validate-response-status`, { params })
      .pipe(
        catchError(error => throwError(() => error))
      );
  }

  validateTestTakers(workspaceId: number): Observable<TestTakersValidationDto> {
    return this.http
      .get<TestTakersValidationDto>(
        `${this.serverUrl}admin/workspace/${workspaceId}/files/validate-testtakers`,
        {}
      )
      .pipe(
        catchError(error => throwError(() => error))
      );
  }

  validateGroupResponses(
    workspaceId: number,
    page: number = 1,
    limit: number = 10
  ): Observable<{
    testTakersFound: boolean;
    groupsWithResponses: { group: string; hasResponse: boolean }[];
    allGroupsHaveResponses: boolean;
    total: number;
    totalGroupsWithoutResponses: number;
    page: number;
    limit: number;
  }> {
    const params = new HttpParams()
      .set('page', page.toString())
      .set('limit', limit.toString());

    return this.http
      .get<{
      testTakersFound: boolean;
      groupsWithResponses: { group: string; hasResponse: boolean }[];
      allGroupsHaveResponses: boolean;
      total: number;
      totalGroupsWithoutResponses: number;
      page: number;
      limit: number;
    }>(
        `${this.serverUrl}admin/workspace/${workspaceId}/files/validate-group-responses`,
        { params }
      )
      .pipe(
        catchError(error => throwError(() => error))
      );
  }

  validateDuplicateResponses(
    workspaceId: number,
    page: number = 1,
    limit: number = 10
  ): Observable<DuplicateResponsesResultDto> {
    const params = new HttpParams()
      .set('page', page.toString())
      .set('limit', limit.toString());

    return this.http
      .get<DuplicateResponsesResultDto>(
        `${this.serverUrl}admin/workspace/${workspaceId}/files/validate-duplicate-responses`,
        { params }
      )
      .pipe(
        catchError(error => throwError(() => error))
      );
  }

  resolveDuplicateResponses(
    workspaceId: number,
    resolutionData: ResolveDuplicateResponsesRequestDto
  ): Observable<ResolveDuplicateResponsesResponseDto> {
    return this.http
      .post<ResolveDuplicateResponsesResponseDto>(
        `${this.serverUrl}admin/workspace/${workspaceId}/responses/resolve-duplicates`,
        resolutionData,
        {}
      )
      .pipe(
        catchError(() => of({
          resolvedCount: 0,
          success: false
        })
        )
      );
  }

  deleteInvalidResponses(
    workspaceId: number,
    responseIds: number[]
  ): Observable<number> {
    const params = new HttpParams().set('responseIds', responseIds.join(','));
    return this.http
      .delete<number>(
        `${this.serverUrl}admin/workspace/${workspaceId}/files/invalid-responses`,
        { params }
      )
      .pipe(catchError(() => of(0)));
  }

  deleteAllInvalidResponses(
    workspaceId: number,
    validationType:
    | 'variables'
    | 'variableTypes'
    | 'responseStatus'
    | 'duplicateResponses'
  ): Observable<number> {
    const params = new HttpParams().set('validationType', validationType);
    return this.http
      .delete<number>(
        `${this.serverUrl}admin/workspace/${workspaceId}/files/all-invalid-responses`,
        { params }
      )
      .pipe(catchError(() => of(0)));
  }

  createValidationTask(
    workspaceId: number,
    type:
    | 'variables'
    | 'variableTypes'
    | 'responseStatus'
    | 'testTakers'
    | 'testFiles'
    | 'groupResponses'
    | 'deleteResponses'
    | 'deleteAllResponses'
    | 'deleteTestResults'
    | 'deleteTestResultResponses'
    | 'deleteTestLogs'
    | 'duplicateResponses',
    page?: number,
    limit?: number,
    additionalData?: Record<string, unknown>
  ): Observable<ValidationTaskDto> {
    let params = new HttpParams().set('type', type);

    if (page) {
      params = params.set('page', page.toString());
    }

    if (limit) {
      params = params.set('limit', limit.toString());
    }

    return this.http
      .post<ValidationTaskDto>(
        `${this.serverUrl}admin/workspace/${workspaceId}/validation-tasks`,
        additionalData ? { additionalData } : null,
        { params }
      )
      .pipe(
        catchError(error => {
          throw error;
        })
      );
  }

  createDeleteResponsesTask(
    workspaceId: number,
    responseIds: number[]
  ): Observable<ValidationTaskDto> {
    return this.createValidationTask(
      workspaceId,
      'deleteResponses',
      undefined,
      undefined,
      { responseIds }
    );
  }

  createDeleteAllResponsesTask(
    workspaceId: number,
    validationType:
    | 'variables'
    | 'variableTypes'
    | 'responseStatus'
    | 'duplicateResponses'
  ): Observable<ValidationTaskDto> {
    return this.createValidationTask(
      workspaceId,
      'deleteAllResponses',
      undefined,
      undefined,
      { validationType }
    );
  }

  getValidationTask(
    workspaceId: number,
    taskId: number
  ): Observable<ValidationTaskDto> {
    return this.http
      .get<ValidationTaskDto>(
        `${this.serverUrl}admin/workspace/${workspaceId}/validation-tasks/${taskId}`,
        {}
      )
      .pipe(
        catchError(error => {
          throw error;
        })
      );
  }

  getValidationTasks(workspaceId: number): Observable<ValidationTaskDto[]> {
    return this.http
      .get<
      ValidationTaskDto[]
    >(`${this.serverUrl}admin/workspace/${workspaceId}/validation-tasks`, {})
      .pipe(
        catchError(error => {
          // Error occurred while getting validation tasks
          throw error;
        })
      );
  }

  getValidationResults(
    workspaceId: number,
    taskId: number
  ): Observable<unknown> {
    return this.http
      .get<unknown>(
        `${this.serverUrl}admin/workspace/${workspaceId}/validation-tasks/${taskId}/results`,
        {}
      )
      .pipe(
        catchError(error => {
          throw error;
        })
      );
  }

  pollValidationTask(
    workspaceId: number,
    taskId: number,
    pollInterval: number = 2000
  ): Observable<ValidationTaskDto> {
    return pollJobStatus(() => this.getValidationTask(workspaceId, taskId), pollInterval, pollInterval).pipe(
      filter(
        task => task.status !== 'pending' && task.status !== 'processing'
      ),
      take(1)
    );
  }

  getLastValidationResults(
    workspaceId: number
  ): Observable<Record<string, { task: ValidationTaskDto; result: unknown }>> {
    return this.getValidationTasks(workspaceId).pipe(
      switchMap(tasks => {
        // Filter completed tasks and group by validation type
        const completedTasks = tasks.filter(
          task => task.status === 'completed'
        );
        const tasksByType: Record<string, ValidationTaskDto[]> = {};

        for (const task of completedTasks) {
          if (!tasksByType[task.validation_type]) {
            tasksByType[task.validation_type] = [];
          }
          tasksByType[task.validation_type].push(task);
        }

        // Get the most recent task for each type
        const latestTasks: Record<string, ValidationTaskDto> = {};
        for (const type in tasksByType) {
          if (Object.prototype.hasOwnProperty.call(tasksByType, type)) {
            // Sort by creation date in descending order
            tasksByType[type].sort(
              (a, b) => new Date(b.created_at).getTime() -
                new Date(a.created_at).getTime()
            );
            latestTasks[type] = tasksByType[type][0];
          }
        }

        const resultObservables: Array<
          Observable<[string, { task: ValidationTaskDto; result: unknown }]>
        > = [];

        for (const type in latestTasks) {
          if (Object.prototype.hasOwnProperty.call(latestTasks, type)) {
            const task = latestTasks[type];
            resultObservables.push(
              this.getValidationResults(workspaceId, task.id).pipe(
                map<
                  unknown,
                  [string, { task: ValidationTaskDto; result: unknown }]
                >(
                  result => [type, { task, result }] as [
                    string,
                    { task: ValidationTaskDto; result: unknown }
                  ]
                ),
                catchError(() => of([type, { task, result: null }] as [
                  string,
                  { task: ValidationTaskDto; result: unknown }
                ])
                )
              )
            );
          }
        }

        if (resultObservables.length === 0) {
          return of<
            Record<string, { task: ValidationTaskDto; result: unknown }>
          >({});
        }

        return forkJoin<
          [string, { task: ValidationTaskDto; result: unknown }][]
        >(resultObservables).pipe(
          map<
            [string, { task: ValidationTaskDto; result: unknown }][],
            Record<string, { task: ValidationTaskDto; result: unknown }>
          >(results => {
            const resultMap: Record<
              string,
              { task: ValidationTaskDto; result: unknown }
            > = {};
            for (const [type, data] of results) {
              resultMap[type] = data;
            }
            return resultMap;
          })
        );
      }),
      catchError(() => of<Record<string, { task: ValidationTaskDto; result: unknown }>>({})
      )
    );
  }
}
