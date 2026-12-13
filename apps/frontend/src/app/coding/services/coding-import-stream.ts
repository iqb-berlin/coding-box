import type { ExternalCodingImportResultDto } from '../../../../../../api-dto/coding/external-coding-import-result.dto';

interface PreviewEvent {
  error?: boolean;
  message?: string;
  progress?: number;
  result?: ExternalCodingImportResultDto;
}

function isPreview(result?: ExternalCodingImportResultDto): result is ExternalCodingImportResultDto {
  return !!result && typeof result.message === 'string' &&
    Number.isInteger(result.processedRows) && Number.isInteger(result.updatedRows) &&
    Array.isArray(result.errors) && Array.isArray(result.affectedRows);
}

function readEvent(line: string): PreviewEvent | undefined {
  if (!line.startsWith('data:')) return undefined;
  try {
    return JSON.parse(line.slice(5)) as PreviewEvent;
  } catch {
    // Ignore malformed lines. A stream without a valid result still fails at EOF.
    return undefined;
  }
}

/** The preview endpoint sends one JSON object per data line, split arbitrarily across chunks. */
export async function readCodingPreview(
  body: ReadableStream<Uint8Array>,
  onProgress: (progress: number, message: string) => void,
  signal: AbortSignal
): Promise<ExternalCodingImportResultDto | undefined> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split('\n');
      buffer = done ? '' : lines.pop() ?? '';
      for (const line of lines) {
        if (signal.aborted) return undefined;
        const event = readEvent(line);
        if (!event) continue;
        if (event.error) throw new Error(event.message);
        if (isPreview(event.result)) return event.result;
        if (typeof event.progress === 'number' && Number.isFinite(event.progress)) {
          onProgress(event.progress, event.message ?? '');
        }
      }
      if (done) return undefined;
    }
    return undefined;
  } finally {
    reader.releaseLock();
  }
}
