import type { RequestBody } from '../request-contracts';

export type ExternalCodingImportDto = RequestBody<'ExternalCodingImportDto'>;

/** Selection, preview and queued imports must dispatch the same file to the same reader. */
export function getExternalCodingFileType(fileName: string): 'csv' | 'excel' | undefined {
  const name = fileName.toLowerCase();
  if (name.endsWith('.csv')) return 'csv';
  if (name.endsWith('.xlsx') || name.endsWith('.xls')) return 'excel';
  return undefined;
}
