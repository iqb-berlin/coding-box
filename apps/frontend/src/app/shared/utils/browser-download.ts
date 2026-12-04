import { HttpClient } from '@angular/common/http';
import { Observable, map } from 'rxjs';

// The backend scopes its ticket cookie to the internal /api/ download path.
export function canPrepareBrowserDownload(apiUrl: string): boolean {
  const api = new URL(apiUrl, document.baseURI);
  return window.isSecureContext && api.origin === window.location.origin &&
    api.pathname.replace(/\/$/, '') === '/api';
}

export function prepareBrowserDownload(http: HttpClient, downloadUrl: string): Observable<string> {
  return http.get(`${downloadUrl}/prepare`).pipe(map(() => `${downloadUrl}/file`));
}

export function downloadInBrowser(file: Blob | string, filename: string): void {
  const link = document.createElement('a');
  link.href = typeof file === 'string' ? file : window.URL.createObjectURL(file);
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  if (typeof file !== 'string') window.URL.revokeObjectURL(link.href);
}
