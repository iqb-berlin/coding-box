import { HttpParams } from '@angular/common/http';

export interface CodingJobListOptions {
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

export function codingJobListParams(
  options: CodingJobListOptions, page?: number, limit?: number
): HttpParams {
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
    params = params.set(
      'includeIssueSummary',
      options.includeIssueSummary.toString()
    );
  }

  return params;
}
