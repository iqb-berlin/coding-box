import {
  Observable, catchError, map, of, timeout
} from 'rxjs';
import type { TestResultsUploadResultDto } from '../../../../../../api-dto/files/test-results-upload-result.dto';
import type { TestPersonCodingService } from '../../coding/services/test-person-coding.service';

const RESULT_DETAILS_TIMEOUT_MS = 5000;

export type UploadCodingContext = {
  codingFreshness: TestResultsUploadResultDto['codingFreshness'] | null;
  codingFreshnessLoadFailed: boolean;
};

function getLatestCodingFreshness(
  completedResults: TestResultsUploadResultDto[]
): TestResultsUploadResultDto['codingFreshness'] | null {
  for (let index = completedResults.length - 1; index >= 0; index -= 1) {
    const codingFreshness = completedResults[index].codingFreshness;
    if (codingFreshness) return codingFreshness;
  }
  return null;
}

export function loadUploadCodingContext(
  codingService: TestPersonCodingService,
  workspaceId: number,
  completedResults: TestResultsUploadResultDto[],
  shouldLoadCodingFreshness: boolean
): Observable<UploadCodingContext> {
  const completedCodingFreshness = getLatestCodingFreshness(completedResults);
  return completedCodingFreshness?.hasChangedCodedResults !== undefined || !shouldLoadCodingFreshness ?
    of({ codingFreshness: completedCodingFreshness, codingFreshnessLoadFailed: false }) :
    codingService.getCodingFreshness(workspaceId, { reportErrors: true }).pipe(
      timeout(RESULT_DETAILS_TIMEOUT_MS),
      map(codingFreshness => ({ codingFreshness, codingFreshnessLoadFailed: false })),
      catchError(() => of({ codingFreshness: null, codingFreshnessLoadFailed: true }))
    );
}
