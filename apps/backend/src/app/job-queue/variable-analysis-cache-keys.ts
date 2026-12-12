export function getVariableComboChunkKey(cacheKey: string, index: number): string {
  return `${cacheKey}:variable-combos:${index}`;
}

export function getFrequencyChunkKey(cacheKey: string, index: number): string {
  return `${cacheKey}:frequencies:${index}`;
}
