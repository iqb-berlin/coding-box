import { Logger } from '@nestjs/common';
import type { CacheService } from '../cache/cache.service';
import type { VariableAnalysisResultDto, VariableCombo } from '../admin/variable-analysis/dto/variable-analysis-result.dto';
import type { VariableFrequencyDto } from '../../../../../api-dto/coding/variable-analysis-result.dto';
import type { VariableAnalysisResultCacheManifest } from './job-queue.service';
import { getVariableComboChunkKey, getFrequencyChunkKey } from './variable-analysis-cache-keys';
import { getErrorMessage } from '../utils/error.util';

type CachedResult = VariableAnalysisResultDto | VariableAnalysisResultCacheManifest;
type FrequencyEntry = [string, VariableFrequencyDto[]];
type ChunkKey = (cacheKey: string, index: number) => string;

const chunkSize = 100;
const ttlSeconds = 86400;

export function isVariableAnalysisResult(value: unknown): value is VariableAnalysisResultDto {
  return typeof value === 'object' && value !== null &&
    'variableCombos' in value && Array.isArray(value.variableCombos) &&
    'frequencies' in value && typeof value.frequencies === 'object' && value.frequencies !== null &&
    'total' in value && typeof value.total === 'number';
}

function validCount(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** The worker and the API share the same chunk layout and publication order. */
export class VariableAnalysisResultStore {
  private readonly logger = new Logger(VariableAnalysisResultStore.name);

  constructor(private readonly cache: Pick<CacheService, 'get' | 'set' | 'delete'>) {}

  async read(key: string): Promise<CachedResult | null> {
    const value = await this.cache.get<CachedResult>(key);
    if (!value || isVariableAnalysisResult(value)) return value;
    return value.storage === 'chunked' && validCount(value.variableComboChunks) &&
      validCount(value.frequencyChunks) && validCount(value.total) ? value : null;
  }

  async write(key: string, workspaceId: number, result: VariableAnalysisResultDto): Promise<VariableAnalysisResultCacheManifest | null> {
    const written: string[] = [];
    const save = async (target: string, value: unknown) => {
      if (!await this.cache.set(target, value, ttlSeconds)) throw new Error('Analysis cache write failed');
      written.push(target);
    };
    const writeChunks = async <T>(items: T[], keyFor: ChunkKey) => {
      let index = 0;
      for (let offset = 0; offset < items.length; offset += chunkSize) {
        await save(keyFor(key, index), items.slice(offset, offset + chunkSize));
        index += 1;
      }
      return index;
    };
    try {
      const variableComboChunks = await writeChunks(result.variableCombos, getVariableComboChunkKey);
      const frequencyChunks = await writeChunks(Object.entries(result.frequencies), getFrequencyChunkKey);
      const manifest: VariableAnalysisResultCacheManifest = {
        storage: 'chunked',
        workspaceId,
        total: result.total,
        variableComboChunks,
        frequencyChunks,
        storedAt: new Date().toISOString()
      };
      // The manifest is the commit point. Never publish an incomplete result.
      await save(key, manifest);
      return manifest;
    } catch (error) {
      this.logger.error(`Failed to store analysis result: ${getErrorMessage(error)}`);
      await Promise.allSettled([...written, key].map(target => this.cache.delete(target)));
      return null;
    }
  }

  private async visit<T>(key: string, count: number, keyFor: ChunkKey, consume: (row: T) => void): Promise<boolean> {
    for (let index = 0; index < count; index += 1) {
      const rows = await this.cache.get<T[]>(keyFor(key, index));
      if (!Array.isArray(rows)) return false;
      for (const row of rows) consume(row);
    }
    return true;
  }

  visitCombos(key: string, manifest: VariableAnalysisResultCacheManifest, consume: (combo: VariableCombo) => void) {
    return this.visit(key, manifest.variableComboChunks, getVariableComboChunkKey, consume);
  }

  visitFrequencies(key: string, manifest: VariableAnalysisResultCacheManifest, consume: (entry: FrequencyEntry) => void) {
    return this.visit(key, manifest.frequencyChunks, getFrequencyChunkKey, consume);
  }

  async delete(key: string): Promise<void> {
    const result = await this.read(key);
    if (result && 'storage' in result) {
      await Promise.all([
        ...Array.from({ length: result.variableComboChunks }, (_, i) => this.cache.delete(getVariableComboChunkKey(key, i))),
        ...Array.from({ length: result.frequencyChunks }, (_, i) => this.cache.delete(getFrequencyChunkKey(key, i)))
      ]);
    }
    await this.cache.delete(key);
  }
}
