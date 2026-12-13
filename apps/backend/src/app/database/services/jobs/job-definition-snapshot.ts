import * as fastCsv from 'fast-csv';
import type {
  JobDefinition,
  JobDefinitionDistributionSnapshot,
  JobDefinitionDistributionSnapshotDoubleCodingInfo,
  JobDefinitionDistributionSnapshotSource
} from '../../entities/job-definition.entity';
import type { JobDefinitionRefreshPreviewDto } from '../../../../../../../api-dto/coding/job-refresh.dto';
import { sanitizeCsvText } from '../../../utils/csv.util';
import type { DefinitionDistributionRequest } from './job-definition-distribution';

type DistributionResultDoubleCodingInfo = {
  totalCases: number;
  distinctCases?: number;
  codingTasksTotal?: number;
  doubleCodedCases: number;
  singleCodedCasesAssigned: number;
  doubleCodedCasesPerCoder?: Record<string, number>;
  doubleCodedCasesPerCoderId?: Record<string, number>;
};

export type DistributionResultForSnapshot = {
  success: boolean;
  distribution: Record<string, Record<string, number>>;
  distributionByCoderId?: Record<string, Record<string, number>>;
  doubleCodingInfo: Record<string, DistributionResultDoubleCodingInfo>;
  aggregationInfo: Record<string, { uniqueCases: number; totalResponses: number }>;
  matchingFlags: string[];
  pairDistribution?: Record<string, number>;
  tasksPerCoder?: Record<string, number>;
  coderWeights?: Record<string, number>;
  preview?: JobDefinitionRefreshPreviewDto;
  jobs: {
    itemKey?: string;
    coderId: number;
    variable: { unitName: string; variableId: string };
    jobId: number;
    caseCount: number;
  }[];
};

const JOB_DEFINITION_DISTRIBUTION_CSV_HEADERS = [
  'Job-Definition-ID',
  'Job-Definition-Name',
  'Snapshot-Zeitpunkt',
  'Quelle',
  'Typ',
  'Variable/Buendel',
  'Coder-ID',
  'Coder',
  'Fallzahl',
  'Gesamt',
  'Doppelt kodiert',
  'Einfach zugewiesen',
  'Doppelt kodiert fuer Coder'
] as const;

type JobDefinitionDistributionCsvRow = Record<
typeof JOB_DEFINITION_DISTRIBUTION_CSV_HEADERS[number],
string | number
>;

function buildSnapshotDoubleCodingInfo(
  doubleCodingInfo: Record<string, DistributionResultDoubleCodingInfo>
): Record<string, JobDefinitionDistributionSnapshotDoubleCodingInfo> {
  return Object.fromEntries(
    Object.entries(doubleCodingInfo).map(([itemKey, info]) => [
      itemKey,
      {
        totalCases: info.totalCases,
        distinctCases: info.distinctCases,
        codingTasksTotal: info.codingTasksTotal,
        doubleCodedCases: info.doubleCodedCases,
        singleCodedCasesAssigned: info.singleCodedCasesAssigned,
        doubleCodedCasesPerCoderId: info.doubleCodedCasesPerCoderId || {}
      }
    ])
  );
}

export function buildDistributionSnapshot(
  source: JobDefinitionDistributionSnapshotSource,
  request: DefinitionDistributionRequest,
  result: DistributionResultForSnapshot
): JobDefinitionDistributionSnapshot {
  return {
    version: 1,
    source,
    createdAt: new Date().toISOString(),
    distributionSeed: request.distributionSeed,
    selectedVariables: request.selectedVariables,
    selectedVariableBundles: request.selectedVariableBundles,
    selectedCoders: request.selectedCoders.map(coder => ({
      coderId: coder.id,
      capacityPercent: coder.capacityPercent
    })),
    settings: {
      maxCodingCases: request.maxCodingCases,
      doubleCodingAbsolute: request.doubleCodingAbsolute,
      doubleCodingPercentage: request.doubleCodingPercentage,
      caseOrderingMode: request.caseOrderingMode
    },
    distributionByCoderId: result.distributionByCoderId || {},
    doubleCodingInfo: buildSnapshotDoubleCodingInfo(result.doubleCodingInfo || {}),
    aggregationInfo: result.aggregationInfo || {},
    matchingFlags: result.matchingFlags || [],
    pairDistribution: result.pairDistribution || {},
    tasksPerCoder: result.tasksPerCoder || {},
    coderWeights: result.coderWeights || {},
    jobs: (result.jobs || []).map(job => ({
      itemKey: job.itemKey,
      coderId: job.coderId,
      variable: job.variable,
      jobId: job.jobId,
      caseCount: job.caseCount
    })),
    ...(result.preview ? { refreshPreview: result.preview } : {})
  };
}

export function getSnapshotCoderIds(snapshot: JobDefinitionDistributionSnapshot): number[] {
  const coderIds = new Set<number>();

  (snapshot.selectedCoders || []).forEach(coder => {
    coderIds.add(coder.coderId);
  });

  Object.values(snapshot.distributionByCoderId || {}).forEach(coderCases => {
    Object.keys(coderCases || {}).forEach(coderId => {
      const parsedCoderId = Number(coderId);
      if (Number.isFinite(parsedCoderId)) {
        coderIds.add(parsedCoderId);
      }
    });
  });

  return Array.from(coderIds).sort((a, b) => a - b);
}

function createDistributionCsvRows(
  jobDefinitionId: number,
  jobDefinitionName: string,
  snapshot: JobDefinitionDistributionSnapshot,
  coderIds: number[],
  coderNamesById: Map<number, string>
): JobDefinitionDistributionCsvRow[] {
  return Object.entries(snapshot.distributionByCoderId || {})
    .sort(([itemKeyA], [itemKeyB]) => itemKeyA.localeCompare(itemKeyB))
    .flatMap(([itemKey, coderCases]) => {
      const doubleCodingInfo = snapshot.doubleCodingInfo?.[itemKey];
      const fallbackTotalCases = Object.values(coderCases || {}).reduce(
        (sum, caseCount) => sum + caseCount,
        0
      );
      const totalCases = getSnapshotDistinctCaseCount(
        doubleCodingInfo,
        snapshot.aggregationInfo?.[itemKey]?.uniqueCases,
        fallbackTotalCases
      );

      return coderIds.map(coderId => ({
        'Job-Definition-ID': jobDefinitionId,
        'Job-Definition-Name': sanitizeCsvText(jobDefinitionName),
        'Snapshot-Zeitpunkt': sanitizeCsvText(snapshot.createdAt),
        Quelle: sanitizeCsvText(getSnapshotSourceLabel(snapshot.source)),
        Typ: sanitizeCsvText(getSnapshotItemType(itemKey)),
        'Variable/Buendel': sanitizeCsvText(getSnapshotItemLabel(snapshot, itemKey)),
        'Coder-ID': coderId,
        Coder: sanitizeCsvText(coderNamesById.get(coderId) || `Coder ${coderId}`),
        Fallzahl: coderCases?.[String(coderId)] || 0,
        Gesamt: totalCases,
        'Doppelt kodiert': doubleCodingInfo?.doubleCodedCases || 0,
        'Einfach zugewiesen': doubleCodingInfo?.singleCodedCasesAssigned || 0,
        'Doppelt kodiert fuer Coder': doubleCodingInfo?.doubleCodedCasesPerCoderId?.[String(coderId)] || 0
      }));
    });
}

function getSnapshotDistinctCaseCount(
  doubleCodingInfo: JobDefinitionDistributionSnapshotDoubleCodingInfo | undefined,
  aggregationUniqueCases: number | undefined,
  fallbackTotalCases: number
): number {
  const legacySelectedCases = doubleCodingInfo ?
    doubleCodingInfo.doubleCodedCases + doubleCodingInfo.singleCodedCasesAssigned :
    undefined;
  const snapshotCaseCount = [
    doubleCodingInfo?.distinctCases,
    legacySelectedCases,
    aggregationUniqueCases,
    doubleCodingInfo?.totalCases,
    fallbackTotalCases
  ].find(caseCount => typeof caseCount === 'number' && Number.isFinite(caseCount));

  return snapshotCaseCount ?? fallbackTotalCases;
}

function getSnapshotSourceLabel(source: JobDefinitionDistributionSnapshotSource): string {
  return source === 'refresh' ? 'Neuverteilung' : 'Ersterstellung';
}

function getSnapshotItemType(itemKey: string): string {
  return itemKey.startsWith('bundle:') ? 'Buendel' : 'Variable';
}

function getSnapshotItemLabel(
  snapshot: JobDefinitionDistributionSnapshot,
  itemKey: string
): string {
  if (itemKey.startsWith('bundle:')) {
    const bundleId = Number(itemKey.slice('bundle:'.length));
    const bundle = snapshot.selectedVariableBundles.find(selectedBundle => selectedBundle.id === bundleId);
    return bundle?.name || itemKey;
  }

  const parts = itemKey.split('::');
  if (parts.length === 2) {
    return `${parts[0]} -> ${parts[1]}`;
  }

  return itemKey;
}

export function writeDistributionCsv(
  jobDefinition: Pick<JobDefinition, 'id' | 'name'>,
  snapshot: JobDefinitionDistributionSnapshot,
  coderIds: number[],
  coderNamesById: Map<number, string>
): Promise<string> {
  const rows = createDistributionCsvRows(
    jobDefinition.id,
    jobDefinition.name,
    snapshot,
    coderIds,
    coderNamesById
  );

  return fastCsv.writeToString(rows, {
    headers: [...JOB_DEFINITION_DISTRIBUTION_CSV_HEADERS],
    alwaysWriteHeaders: true,
    delimiter: ';',
    quote: '"'
  });
}
