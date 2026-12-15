export interface CaseCoverageOverviewDto {
  totalCasesToCode: number;
  effectiveTotalCasesToCode: number;
  casesInJobs: number;
  effectiveCasesInJobs: number;
  doubleCodedCases: number;
  singleCodedCases: number;
  unassignedCases: number;
  effectiveUnassignedCases: number;
  coveragePercentage: number;
  rawCoveragePercentage: number;
  aggregationActive: boolean;
  aggregationThreshold: number | null;
  aggregatedDuplicateCases: number;
  statusTotalCasesToCode: number;
  responseAnalysisRawCases: number;
  coveredSourceVariableCount: number;
  coveredSourceResponseCount: number;
}

export interface VariableCoverageOverviewDto {
  totalVariables: number;
  coveredVariables: number;
  coveredByDraft: number;
  coveredByPendingReview: number;
  coveredByApproved: number;
  conflictedVariables: number;
  missingVariables: number;
  partiallyAbgedeckteVariablen: number;
  fullyAbgedeckteVariablen: number;
  coveragePercentage: number;
  variableCaseCounts: {
    unitName: string;
    variableId: string;
    caseCount: number;
  }[];
  coverageByStatus: {
    draft: string[];
    pending_review: string[];
    approved: string[];
    conflicted: Array<{
      variableKey: string;
      conflictingDefinitions: Array<{
        id: number;
        name?: string;
        status: string;
      }>;
    }>;
  };
  statusTotalVariables: number;
  coveredSourceVariableCount: number;
  coveredSourceResponseCount: number;
}
