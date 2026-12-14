import {
  deduplicateManualCodingResponses, getManualCodingDeduplicationKey, ManualCodingDeduplicationResponse
} from './aggregation-metrics.util';
import type { SlimResponse } from './coding-job.types';

function withManualCodingDeduplicationFields(
  responses: SlimResponse[]
): Array<SlimResponse & ManualCodingDeduplicationResponse> {
  return responses.map(response => ({
    ...response,
    responseId: response.id,
    variableId: response.variableid
  }));
}

export function deduplicateSlimResponsesForManualCoding(
  responses: SlimResponse[],
  assignedResponseIds: Set<number>
): {
  responses: Array<SlimResponse & ManualCodingDeduplicationResponse>;
  assignedResponseIds: Set<number>;
} {
  const responsesWithCaseFields =
    withManualCodingDeduplicationFields(responses);
  const assignedDeduplicationKeys = new Set(
    responsesWithCaseFields
      .filter(response => assignedResponseIds.has(response.responseId))
      .map(response => getManualCodingDeduplicationKey(response))
  );
  const dedupedResponses =
    deduplicateManualCodingResponses(responsesWithCaseFields);
  const assignedDedupedResponseIds = new Set(
    dedupedResponses
      .filter(response => (
        assignedResponseIds.has(response.responseId) ||
        assignedDeduplicationKeys.has(getManualCodingDeduplicationKey(response))
      ))
      .map(response => response.responseId)
  );

  return {
    responses: dedupedResponses,
    assignedResponseIds: assignedDedupedResponseIds
  };
}
