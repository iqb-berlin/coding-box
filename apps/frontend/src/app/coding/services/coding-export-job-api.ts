import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import type { ExportJobStatusResponseDto } from '../../../../../../api-dto/coding/export-request.dto';
import { prepareBrowserDownload } from '../../shared/utils/browser-download';

type JobActionResult = { success: boolean; message: string };

export class CodingExportJobApi {
  constructor(
    private readonly http: HttpClient,
    private readonly serverUrl: string,
    private readonly headers?: () => Record<string, string>
  ) {}

  private url(workspaceId: number, jobId: string): string {
    return `${this.serverUrl}admin/workspace/${workspaceId}/coding/export/job/${jobId}`;
  }

  status(workspaceId: number, jobId: string): Observable<ExportJobStatusResponseDto> {
    return this.http.get<ExportJobStatusResponseDto>(this.url(workspaceId, jobId), { headers: this.headers?.() });
  }

  download(workspaceId: number, jobId: string): Observable<Blob> {
    return this.http.get(`${this.url(workspaceId, jobId)}/download`, { responseType: 'blob', headers: this.headers?.() });
  }

  prepareDownload(workspaceId: number, jobId: string): Observable<string> {
    return prepareBrowserDownload(this.http, `${this.url(workspaceId, jobId)}/download`);
  }

  cancel(workspaceId: number, jobId: string): Observable<JobActionResult> {
    return this.http.post<JobActionResult>(`${this.url(workspaceId, jobId)}/cancel`, {}, { headers: this.headers?.() });
  }

  delete(workspaceId: number, jobId: string): Observable<JobActionResult> {
    return this.http.delete<JobActionResult>(this.url(workspaceId, jobId), { headers: this.headers?.() });
  }
}
