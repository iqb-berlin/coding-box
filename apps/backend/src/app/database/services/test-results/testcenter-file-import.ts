import type { ImportOptionsDto } from '../../../../../../../api-dto/files/import-options.dto';
import type { ImportWorkspaceOptionKey } from '../../../../../../../api-dto/files/import-workspace-progress.dto';
import type {
  TestFilesUploadResultDto, TestFilesUploadUploadedDto, TestFilesUploadFailedDto, TestFilesUploadConflictDto
} from '../../../../../../../api-dto/files/test-files-upload-result.dto';
import type { TestResultsUploadIssueDto } from '../../../../../../../api-dto/files/test-results-upload-result.dto';

export type ServerFilesResponse = {
  Booklet: TestcenterFile[];
  Resource: TestcenterFile[];
  Unit: TestcenterFile[];
  Testtakers: TestcenterFile[];
};

export type TestcenterFile = {
  name: string;
  size: number;
  modificationTime: number;
  type: string;
  id: string;
  report: [];
  info: {
    label: string;
    description: string;
  };
  data: string;
};

export interface TestcenterFileGroup {
  optionKey: ImportWorkspaceOptionKey;
  files: TestcenterFile[];
}

export function planTestcenterFiles(files: ServerFilesResponse, options: ImportOptionsDto, overwriteIds?: string[]) {
  const resource = (extension: string) => files.Resource.filter(file => file.name.includes(extension));
  const candidates: Record<ImportWorkspaceOptionKey, TestcenterFile[]> = {
    definitions: options.definitions === 'true' ? resource('.voud') : [],
    units: options.units === 'true' ? files.Unit : [],
    player: options.player === 'true' ? resource('.html') : [],
    codings: options.codings === 'true' ? resource('.vocs') : [],
    booklets: options.booklets === 'true' ? files.Booklet : [],
    testTakers: options.testTakers === 'true' ? files.Testtakers : [],
    metadata: options.metadata === 'true' ? resource('.vomd') : []
  };
  const ids = new Set(overwriteIds?.filter(Boolean));
  const keys = Object.keys(candidates) as ImportWorkspaceOptionKey[];
  const groups = keys.map(optionKey => ({
    optionKey,
    files: ids.size ? candidates[optionKey].filter(file => ids.has(file.id)) : candidates[optionKey]
  }));

  // The result reports the source inventory. Progress only counts the selected retry.
  return {
    groups,
    counts: {
      filesPlayer: candidates.player.length,
      filesUnits: candidates.units.length,
      filesDefinitions: candidates.definitions.length,
      filesCodings: candidates.codings.length,
      filesBooklets: candidates.booklets.length,
      filesTestTakers: candidates.testTakers.length,
      filesMetadata: candidates.metadata.length
    }
  };
}

/** Accumulate one per-file response at a time, keeping progress and result counts aligned. */
export class TestcenterFileResults {
  private total = 0;
  private readonly uploadedFiles: TestFilesUploadUploadedDto[] = [];
  private readonly failedFiles: TestFilesUploadFailedDto[] = [];
  private readonly conflicts: TestFilesUploadConflictDto[] = [];
  private readonly issues: TestResultsUploadIssueDto[] = [];

  add(file: TestcenterFile, result: TestFilesUploadResultDto): { uploaded: number; failed: number } {
    this.total += 1;
    const uploaded = result.uploadedFiles?.length ? result.uploadedFiles : [];
    const failed = result.failedFiles?.length ? result.failedFiles : [];
    if (!uploaded.length && result.uploaded > 0) {
      uploaded.push({ fileId: file.id, filename: file.name, fileType: file.type });
    }
    if (!failed.length && result.failed > 0) failed.push({ filename: file.name });
    this.uploadedFiles.push(...uploaded);
    this.failedFiles.push(...failed);
    this.conflicts.push(...(result.conflicts ?? []));
    this.issues.push(...(result.issues ?? []));
    return { uploaded: uploaded.length, failed: failed.length };
  }

  summary(): TestFilesUploadResultDto {
    return {
      total: this.total,
      uploaded: this.uploadedFiles.length,
      failed: this.failedFiles.length,
      uploadedFiles: this.uploadedFiles,
      failedFiles: this.failedFiles,
      conflicts: this.conflicts,
      issues: this.issues.length ? this.issues : undefined
    };
  }
}
