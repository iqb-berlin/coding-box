import { createMock } from '@golevelup/ts-jest';
import type { SelectQueryBuilder } from 'typeorm';
import type { ResponseEntity } from '../../entities/response.entity';
import { FlatResponseCounts } from './flat-response-counts';

describe('FlatResponseCounts', () => {
  function query(workspaceId = 1, sql = 'SELECT COUNT(id) WHERE workspace_id = $1') {
    const builder = createMock<SelectQueryBuilder<ResponseEntity>>();
    builder.select.mockReturnThis();
    builder.addSelect.mockReturnThis();
    builder.setParameter.mockReturnThis();
    builder.groupBy.mockReturnThis();
    builder.getQueryAndParameters.mockReturnValue([sql, [workspaceId]]);
    return builder;
  }

  it('sums the raw status groups and reuses only the total, never the page rows', async () => {
    const counts = new FlatResponseCounts();
    const overview = query();
    overview.getRawMany.mockResolvedValue([
      { status: 0, count: '2', snapshot: '10:10:' },
      { status: 3, count: '8', snapshot: '10:10:' }
    ]);
    await counts.byStatus(overview);
    const page = query();
    const count = query();
    page.getRawMany.mockResolvedValueOnce([{ responseId: 7, sameSnapshot: true }]).mockResolvedValueOnce([]);
    await expect(counts.firstPage(page, count)).resolves.toEqual([10, [{ responseId: 7, sameSnapshot: true }]]);
    await expect(counts.firstPage(page, count)).resolves.toEqual([0, []]);
    expect(page.setParameter).toHaveBeenCalledWith('countSnapshot', '10:10:');
    expect(count.getRawOne).not.toHaveBeenCalled();
  });

  it('refreshes the saved total after a snapshot change and retries failed counts', async () => {
    const counts = new FlatResponseCounts();
    const page = query();
    const count = query();
    page.getRawMany.mockResolvedValue([{ sameSnapshot: false }]);
    count.getRawOne.mockResolvedValueOnce({ cnt: '2', snapshot: '10:10:' })
      .mockRejectedValueOnce(new Error('count failed'))
      .mockResolvedValueOnce({ cnt: '3', snapshot: '11:11:' });
    await counts.firstPage(page, count);
    await expect(counts.firstPage(page, count)).rejects.toThrow('count failed');
    await counts.firstPage(page, count);
    page.getRawMany.mockResolvedValue([{ sameSnapshot: true }]);
    expect((await counts.firstPage(page, count))[0]).toBe(3);
    expect(page.setParameter).toHaveBeenLastCalledWith('countSnapshot', '11:11:');
    expect(count.getRawOne).toHaveBeenCalledTimes(3);
  });

  it('separates filters and bound parameters even with an unchanged snapshot', async () => {
    const counts = new FlatResponseCounts();
    const page = query();
    page.getRawMany.mockResolvedValue([{ sameSnapshot: true }]);
    const requests = [query(), query(2), query(2, 'SELECT COUNT(id) WHERE workspace_id = $1 AND visible')];
    for (const [index, count] of requests.entries()) {
      count.getRawOne.mockResolvedValue({ cnt: String(index + 1), snapshot: '10:10:' });
      expect((await counts.firstPage(page, count))[0]).toBe(index + 1);
    }
  });
});
