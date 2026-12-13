import { createMutationSummary, TestResultsMutationSummary } from './response-import-mutations';

interface ImportCase {
  name: string;
  mode: 'skip' | 'replace' | 'merge';
  changes: Partial<TestResultsMutationSummary>;
  invalidate: boolean;
}

const cases: ImportCase[] = [
  {
    name: 'new unit', mode: 'skip', changes: { addedUnitIds: [9], addedResponseCount: 1 }, invalidate: true
  },
  {
    name: 'merged response', mode: 'merge', changes: { addedResponseIds: [8] }, invalidate: true
  },
  {
    name: 'replacement', mode: 'replace', changes: { changedUnitIds: [9], changedResponseCount: 1 }, invalidate: true
  },
  {
    name: 'deletion only', mode: 'replace', changes: { deletedResponseCount: 1 }, invalidate: true
  },
  {
    name: 'skipped unit', mode: 'skip', changes: { skippedExistingUnitIds: [9], skippedExistingResponseCount: 1 }, invalidate: false
  }
];

export function responseImportCases() {
  return cases.map(({ changes, ...test }) => ({ ...test, summary: { ...createMutationSummary(), ...changes } }));
}
