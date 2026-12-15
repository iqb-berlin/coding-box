import type { SlimResponse } from './coding-job.types';

type BundleCase = Pick<SlimResponse, 'personLogin' | 'personCode' | 'personGroup' | 'bookletName'>;

export function bundleCaseKey(response: BundleCase): string {
  return [response.personLogin, response.personCode, response.personGroup, response.bookletName].join('\u0000');
}

/** Track actual exclusions before sampling. Equal values alone cannot establish
 * why a variable is missing from a job, especially after settings change. */
export class BundleAggregationExclusions {
  private readonly byCase = new Map<string, number[]>();

  add(bundleId: number | undefined, response: BundleCase, responseId: number): void {
    if (bundleId === undefined) return;
    const key = `${bundleId}\u0000${bundleCaseKey(response)}`;
    const ids = this.byCase.get(key) ?? [];
    ids.push(responseId);
    this.byCase.set(key, ids);
  }

  recordGroup(
    responses: SlimResponse[], representative: SlimResponse | undefined,
    bundleId?: number, assignedIds?: ReadonlySet<number>
  ): void {
    for (const response of responses) {
      if (response !== representative && !assignedIds?.has(response.id)) {
        this.add(bundleId ?? response.variableBundleId, response, response.id);
      }
    }
  }

  get(bundleId: number | undefined, response: BundleCase): number[] | undefined {
    if (bundleId === undefined || !this.byCase.size) return undefined;
    return this.byCase.get(`${bundleId}\u0000${bundleCaseKey(response)}`);
  }

  attach(responses: SlimResponse[], bundleId?: number): SlimResponse[] {
    if (!this.byCase.size) return responses;
    return responses.map(response => {
      const ids = this.get(bundleId ?? response.variableBundleId, response);
      return ids ? { ...response, aggregatedBundleResponseIds: ids } : response;
    });
  }
}
