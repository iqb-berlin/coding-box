import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { SERVER_URL } from '../../injection-tokens';
import { ProcessDto, ProcessPageDto } from '../../../../../../api-dto/workspaces/process-dto';

@Injectable({
  providedIn: 'root'
})
export class WorkspaceProcessesService {
  private http = inject(HttpClient);
  private rawServerUrl = inject(SERVER_URL);

  private get serverUrl(): string {
    return this.rawServerUrl.endsWith('/') ? this.rawServerUrl.slice(0, -1) : this.rawServerUrl;
  }

  getProcessPage(workspaceId: number, offset: number, limit: number): Observable<ProcessPageDto> {
    return this.http.get<ProcessPageDto>(`${this.serverUrl}/admin/workspace/${workspaceId}/processes`, {
      params: { offset, limit }
    });
  }

  getProcesses(workspaceId: number): Observable<ProcessDto[]> {
    return this.http.get<ProcessDto[]>(`${this.serverUrl}/admin/workspace/${workspaceId}/processes`);
  }

  getFileUpload(workspaceId: number): Observable<ProcessDto | null> {
    return this.http.get<ProcessDto | null>(`${this.serverUrl}/admin/workspace/${workspaceId}/processes/test-files-upload`);
  }

  deleteProcess(workspaceId: number, queueName: string, id: string): Observable<boolean> {
    const encodedQueueName = encodeURIComponent(queueName);
    const encodedId = encodeURIComponent(id);
    return this.http.delete<boolean>(
      `${this.serverUrl}/admin/workspace/${workspaceId}/processes/${encodedQueueName}/${encodedId}`
    );
  }
}
