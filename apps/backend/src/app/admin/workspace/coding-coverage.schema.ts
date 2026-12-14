import type { SchemaObject } from '@nestjs/swagger';
import type { CaseCoverageOverviewDto, VariableCoverageOverviewDto } from '../../../../../../api-dto/coding/coding-coverage.dto';

function numeric(description: string): SchemaObject {
  return { type: 'number', description };
}

const SOURCE_COUNTS = {
  coveredSourceVariableCount: numeric('Number of source variables represented by derived manual variables'),
  coveredSourceResponseCount: numeric('Number of source responses excluded because their derived variables are coded manually')
};

export const CASE_COVERAGE_PROPERTIES = {
  totalCasesToCode: numeric('Raw total number of cases that need to be coded'),
  statusTotalCasesToCode: numeric('Raw status total before covered source variables are excluded'),
  responseAnalysisRawCases: numeric('Raw response count covered by response analysis statuses'),
  ...SOURCE_COUNTS,
  effectiveTotalCasesToCode: numeric('Total number of cases after duplicate aggregation is applied'),
  casesInJobs: numeric('Number of cases assigned to coding jobs'),
  effectiveCasesInJobs: numeric('Number of aggregation-adjusted cases covered by coding jobs'),
  doubleCodedCases: numeric('Number of cases that are double-coded'),
  singleCodedCases: numeric('Number of cases that are single-coded'),
  unassignedCases: numeric('Raw number of cases not assigned to any coding job'),
  effectiveUnassignedCases: numeric('Number of aggregation-adjusted cases not assigned to any coding job'),
  coveragePercentage: numeric('Percentage of aggregation-adjusted cases covered by coding jobs'),
  rawCoveragePercentage: numeric('Percentage of raw cases covered by coding jobs'),
  aggregationActive: {
    type: 'boolean',
    description: 'Whether duplicate aggregation is active for this workspace'
  },
  aggregationThreshold: {
    ...numeric('Duplicate aggregation threshold, or null when disabled'),
    nullable: true
  },
  aggregatedDuplicateCases: numeric('Number of raw cases collapsed by duplicate aggregation')
} satisfies Record<keyof CaseCoverageOverviewDto, SchemaObject>;

type CoverageByStatus = VariableCoverageOverviewDto['coverageByStatus'];
type Conflict = CoverageByStatus['conflicted'][number];

const CONFLICT_PROPERTIES = {
  variableKey: { type: 'string', description: 'Variable key in format unitName:variableId' },
  conflictingDefinitions: {
    type: 'array',
    items: {
      type: 'object',
      properties: {
        id: numeric('Job definition ID'),
        name: { type: 'string', description: 'User-facing job definition name' },
        status: { type: 'string', description: 'Job definition status' }
      } satisfies Record<keyof Conflict['conflictingDefinitions'][number], SchemaObject>
    }
  }
} satisfies Record<keyof Conflict, SchemaObject>;

function variableKeys(description: string): SchemaObject {
  return { type: 'array', items: { type: 'string' }, description };
}

const STATUS_PROPERTIES = {
  draft: variableKeys('Variables covered by draft definitions'),
  pending_review: variableKeys('Variables covered by pending review definitions'),
  approved: variableKeys('Variables covered by approved definitions'),
  conflicted: {
    type: 'array',
    items: { type: 'object', properties: CONFLICT_PROPERTIES },
    description: 'Variables with cases assigned to multiple definitions and their conflict details'
  }
} satisfies Record<keyof CoverageByStatus, SchemaObject>;

export const VARIABLE_COVERAGE_PROPERTIES = {
  totalVariables: numeric('Number of variables requiring manual coding after source exclusions'),
  statusTotalVariables: numeric('Raw status variable total before covered source variables are excluded'),
  ...SOURCE_COUNTS,
  coveredVariables: numeric('Total number of variables covered by job definitions'),
  coveredByDraft: numeric('Number of variables covered by draft job definitions'),
  coveredByPendingReview: numeric('Number of variables covered by pending review job definitions'),
  coveredByApproved: numeric('Number of variables covered by approved job definitions'),
  conflictedVariables: numeric('Number of variables with cases assigned to multiple job definitions'),
  missingVariables: numeric('Number of variables not covered by job definitions'),
  partiallyAbgedeckteVariablen: numeric('Number of variables with partial case coverage'),
  fullyAbgedeckteVariablen: numeric('Number of variables with full case coverage'),
  coveragePercentage: numeric('Percentage of variables covered by job definitions'),
  variableCaseCounts: {
    type: 'array',
    items: {
      type: 'object',
      properties: {
        unitName: { type: 'string', description: 'Unit name' },
        variableId: { type: 'string', description: 'Variable ID' },
        caseCount: numeric('Number of coding cases for this variable')
      } satisfies Record<keyof VariableCoverageOverviewDto['variableCaseCounts'][number], SchemaObject>
    },
    description: 'List of all variables with their case counts'
  },
  coverageByStatus: {
    type: 'object',
    properties: STATUS_PROPERTIES,
    description: 'Coverage breakdown by job definition status'
  }
} satisfies Record<keyof VariableCoverageOverviewDto, SchemaObject>;
