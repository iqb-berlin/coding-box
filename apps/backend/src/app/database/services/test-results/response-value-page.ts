import { QueryRunner, SelectQueryBuilder } from 'typeorm';
import { ResponseEntity } from '../../entities/response.entity';

export async function selectResponseValuePage(
  query: SelectQueryBuilder<ResponseEntity>, runner: QueryRunner,
  offset: number, limit: number, descending: boolean
): Promise<{ total: string; ids: number[] }> {
  // Materialize only IDs. Count and paginate the exact same matches, including
  // totals for out-of-range pages. Wide response values stay out of the spool.
  const [sql, params] = query.clone().select('response.id', 'id').getQueryAndParameters();
  const [page] = await runner.query(
    `WITH matches AS MATERIALIZED (${sql})
     SELECT (SELECT COUNT(*) FROM matches) AS total,
       ARRAY(SELECT id FROM matches ORDER BY id ${descending ? 'DESC' : 'ASC'}
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}) AS ids`,
    [...params, limit, offset]
  );
  return page;
}
