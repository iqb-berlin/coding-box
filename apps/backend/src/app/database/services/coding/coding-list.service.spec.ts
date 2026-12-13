import { CodingListService } from './coding-list.service';
import { CodingFileCacheService } from './coding-file-cache.service';
import { CodingListQueryService } from './coding-list-query.service';
import { CodingListStreamService } from './coding-list-stream.service';

describe('CodingListService', () => {
  it('forwards the selected version, profile and output options to the streaming export', async () => {
    const stream = { getCodingResultsByVersionCsvStream: jest.fn().mockResolvedValue('stream') };
    const service = new CodingListService(
      {} as CodingFileCacheService, {} as CodingListQueryService, stream as unknown as CodingListStreamService
    );
    const progress = jest.fn();
    const cancel = jest.fn();
    const args = [5, 'v3', 7, '', 'http://server', true, progress, false, false, cancel] as const;
    await expect(service.getCodingResultsByVersionCsvStream(...args)).resolves.toBe('stream');
    expect(stream.getCodingResultsByVersionCsvStream).toHaveBeenCalledWith(...args);
  });
});
