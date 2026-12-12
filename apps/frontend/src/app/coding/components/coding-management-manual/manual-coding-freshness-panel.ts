import { CodingFreshnessSummaryItemDto } from '../../../../../../../api-dto/coding/coding-freshness.dto';
import type { UiTranslator } from '../../../shared/utils/ui-translator';
import {
  CODING_FRESHNESS_TASK_RESULT_HELP_KEY,
  formatCodingFreshnessResponseCount,
  formatCodingFreshnessTaskResultCount,
  getCodingFreshnessAffectedResponseCount,
  getCodingFreshnessAffectedTaskResultCount,
  getCodingFreshnessAttentionTitle,
  getCodingFreshnessManualReviewGuidanceText,
  getCodingFreshnessSummaryText
} from '../../../shared/utils/coding-freshness-text.util';

export function manualCodingFreshnessPanel(warnings: CodingFreshnessSummaryItemDto[], translate: UiTranslator) {
  const taskResultHelp = translate(CODING_FRESHNESS_TASK_RESULT_HELP_KEY);
  if (warnings.length && warnings.every(item => item.version === 'v3')) {
    const taskResults = formatCodingFreshnessTaskResultCount(translate, getCodingFreshnessAffectedTaskResultCount(warnings));
    const responses = formatCodingFreshnessResponseCount(translate, getCodingFreshnessAffectedResponseCount(warnings));
    return {
      title: translate('coding-management-manual.freshness.second-autocoding-ready-title'),
      summary: translate('coding-management-manual.freshness.second-autocoding-ready-summary', { taskResults, responses }),
      explanation: translate('coding-management-manual.freshness.second-autocoding-ready-help', { taskResultHelp })
    };
  }
  const guidance = getCodingFreshnessManualReviewGuidanceText(translate, warnings);
  return {
    title: getCodingFreshnessAttentionTitle(translate, warnings),
    summary: getCodingFreshnessSummaryText(translate, warnings),
    explanation: guidance ? `${guidance} ${taskResultHelp}` : taskResultHelp
  };
}
