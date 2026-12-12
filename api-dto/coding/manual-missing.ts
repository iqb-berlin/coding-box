/** Issue options are stable across profiles. Their actual codes and scores are profile-specific. */
export const manualMissingIdsByIssueOptionId: ReadonlyMap<number, 'mir' | 'mci'> = new Map([
  [-3, 'mir'],
  [-4, 'mci']
] as const);
