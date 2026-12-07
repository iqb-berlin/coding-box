import { createHash } from 'node:crypto';
import type AdmZip from 'adm-zip';
import { DerivedVariable, isDerivedVariables } from '../../../../../../../api-dto/files/replay-variables';

// Keep the original VOCS portable. Only workspace ZIPs carry this optional companion file.
const prefix = '.coding-box/replay/';

export function schemeReport(data: string, variables: DerivedVariable[]) {
  return {
    schemeHash: createHash('sha256').update(data).digest('hex'),
    derivedVariables: variables.map(({ id, basedOn }) => ({ id, basedOn }))
  };
}

export function matchingReport(data: string | Buffer, info?: Record<string, unknown>) {
  if (!isDerivedVariables(info?.derivedVariables)) return undefined;
  const schemeHash = createHash('sha256').update(data).digest('hex');
  return info.schemeHash === schemeHash ? { schemeHash, derivedVariables: info.derivedVariables } : undefined;
}

export function addArchiveReport(zip: AdmZip, path: string, data: Buffer, info?: Record<string, unknown>): void {
  if (!/\.vocs$/i.test(path)) return;
  const report = matchingReport(data, info);
  if (report) zip.addFile(`${prefix}${path}.json`, Buffer.from(JSON.stringify(report)));
}

export function isWorkspaceEntry(entry: AdmZip.IZipEntry): boolean {
  return !entry.isDirectory && !(entry.entryName.startsWith(prefix) && /\.vocs\.json$/i.test(entry.entryName));
}

export function archiveReport(zip: AdmZip, path: string, data: Buffer) {
  if (!/\.vocs$/i.test(path)) return undefined;
  const entry = zip.getEntry(`${prefix}${path}.json`);
  if (!entry) return undefined;
  try {
    return matchingReport(data, JSON.parse(entry.getData().toString('utf8')))?.derivedVariables;
  } catch {
    // An unreadable optional report must not prevent importing the original scheme.
    return undefined;
  }
}
