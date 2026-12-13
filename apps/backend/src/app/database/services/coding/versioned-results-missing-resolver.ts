import { mapCodeForExport } from '../../../utils/coding-utils';
import { statusNumberToString } from '../../utils/response-status-converter';
import type { CodingItemVersionRow } from './coding-item-builder.service';
import type { ResolvedMissingsProfile } from './missings-profiles.service';

export interface CodingItemVersionExportValue {
  code: number | '';
  score: number | 'NA' | '';
}

export const exportedVersions = {
  v1: ['v1'],
  v2: ['v1', 'v2'],
  v3: ['v1', 'v2', 'v3']
} as const;

const missingIdByStatus = new Map([
  ['INVALID', 'mir'],
  ['CODING_ERROR', 'mci'],
  ['UNSET', 'mbi_mbo'],
  ['DISPLAYED', 'mbi_mbo'],
  ['PARTLY_DISPLAYED', 'mbi_mbo'],
  ['NOT_REACHED', 'mnr']
]);

function missingValue(profile: ResolvedMissingsProfile, id: string): CodingItemVersionExportValue {
  const missing = profile.byId.get(id);
  if (!missing) throw new Error(`Missing export value ${id} in profile ${profile.id}`);
  return { code: missing.code, score: missing.score ?? 'NA' };
}

const resolveExportValue = (
  status: number | null,
  code: number | null,
  score: number | null,
  profile: ResolvedMissingsProfile,
  resolveStatusMissing: boolean
): CodingItemVersionExportValue => {
  if (code === -3) {
    return missingValue(profile, 'mir');
  }
  if (code === -4) {
    return missingValue(profile, 'mci');
  }

  const mappedCode = mapCodeForExport(code);
  if (mappedCode !== null || score !== null) {
    return {
      code: mappedCode ?? '',
      score: score ?? (mappedCode !== null && mappedCode < 0 ? 'NA' : '')
    };
  }

  if (!resolveStatusMissing) {
    return { code: '', score: '' };
  }

  const statusName = status === null ? null : statusNumberToString(status);
  const missingId = statusName ? missingIdByStatus.get(statusName) : undefined;
  if (!missingId) {
    return { code: '', score: '' };
  }

  return missingValue(profile, missingId);
};

const suffix = { v1: 'V1', v2: 'V2', v3: 'V3' } as const;

type ExportVersion = keyof typeof exportedVersions;

interface VersionedExportValue extends CodingItemVersionExportValue {
  key: ExportVersion;
  status: number | null;
}

export function resolveVersionedExportValues(
  row: CodingItemVersionRow,
  targetVersion: ExportVersion,
  profile: ResolvedMissingsProfile
): VersionedExportValue[] {
  return exportedVersions[targetVersion].map(key => {
    const version = suffix[key];
    const status = row[`status${version}`];
    // V2 retains unassigned manual results. Only V1 and V3 infer missings from the status.
    const value = resolveExportValue(status, row[`code${version}`], row[`score${version}`], profile, key !== 'v2');
    return { key, status, ...value };
  });
}
