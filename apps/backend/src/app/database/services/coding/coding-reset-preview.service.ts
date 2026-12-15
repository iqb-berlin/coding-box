import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { withPostgresLockSession } from '../shared/postgres-lock-session.util';
import { ResponseEntity } from '../../entities/response.entity';
import { ResetCodingPreviewResult, ResetCodingScope } from '../../../../../../../api-dto/coding/reset-coding-preview.dto';
import { codingResetCleanupCondition, codingResetConditions, codingResetScopeQuery } from './coding-reset-scope.util';

@Injectable()
export class CodingResetPreviewService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) { }

  async listUnits(workspaceId: number): Promise<string[]> {
    const rows = await this.dataSource.query<{ name: string }[]>(`
      SELECT DISTINCT u.name FROM unit u JOIN booklet b ON b.id = u.bookletid
      JOIN persons p ON p.id = b.personid WHERE p.workspace_id = $1 AND u.name <> '' ORDER BY u.name
    `, [workspaceId]);
    return rows.map(row => row.name);
  }

  async preview(workspaceId: number, scope: ResetCodingScope, isSuperseded?: () => Promise<boolean>): Promise<ResetCodingPreviewResult> {
    return withPostgresLockSession(this.dataSource, runner => {
      // Use the application entity metadata on a dedicated connection so replacement requests can use the pool.
      const session = this.dataSource.createEntityManager(runner);
      return session.transaction('REPEATABLE READ', manager => this.previewSnapshot(manager, workspaceId, scope, isSuperseded));
    });
  }

  private async previewSnapshot(manager: EntityManager, workspaceId: number, scope: ResetCodingScope,
                                isSuperseded?: () => Promise<boolean>): Promise<ResetCodingPreviewResult> {
    await manager.query('SET TRANSACTION READ ONLY');
    await manager.query("SET LOCAL statement_timeout = '120s'");
    if (!isSuperseded) return this.count(manager, workspaceId, scope);
    if (await isSuperseded()) throw new Error('Reset preview superseded');
    const [{ pid }] = await manager.query<{ pid: number }[]>('SELECT pg_backend_pid() AS pid');
    let checking: Promise<void> | undefined;
    const timer = setInterval(() => {
      checking ??= isSuperseded().then(async superseded => {
        if (superseded) {
          await withPostgresLockSession(this.dataSource, runner => runner.query('SELECT pg_cancel_backend($1)', [pid]));
        }
      }).catch(error => Logger.warn(error, CodingResetPreviewService.name)).finally(() => { checking = undefined; });
    }, 500);
    try {
      return await this.count(manager, workspaceId, scope);
    } finally {
      clearInterval(timer);
      // Keep this connection leased until any cancellation targeting its PID finishes.
      await checking;
    }
  }

  private async count(manager: EntityManager, workspaceId: number, scope: ResetCodingScope): Promise<ResetCodingPreviewResult> {
    const unknownUnits = await this.unknownFilters(manager, workspaceId, scope, 'unit');
    const unknownVariables = unknownUnits.length ? [] : await this.unknownFilters(manager, workspaceId, scope, 'variable');
    if (unknownUnits.length || unknownVariables.length) {
      return {
        status: 'invalid-filters',
        unknownUnits,
        unknownVariables,
        affectedResponseCount: null,
        resetResponseCount: null,
        deletedGeneratedResponseCount: null,
        checkedAt: new Date().toISOString()
      };
    }
    const target = codingResetConditions(scope.version).join(' AND ');
    const cleanup = codingResetCleanupCondition(scope.version);
    const counts = await codingResetScopeQuery(manager.getRepository(ResponseEntity), workspaceId, scope.unitFilters, scope.variableFilters)
      .andWhere(`((${target}) OR ${cleanup})`)
      .select('COUNT(*)', 'affected')
      .addSelect(`COUNT(*) FILTER (WHERE ${target})`, 'reset')
      .addSelect(`COUNT(*) FILTER (WHERE ${cleanup})`, 'deleted')
      .getRawOne<{ affected: string; reset: string; deleted: string }>();
    return {
      status: 'valid',
      unknownUnits: [],
      unknownVariables: [],
      affectedResponseCount: Number(counts?.affected ?? 0),
      resetResponseCount: Number(counts?.reset ?? 0),
      deletedGeneratedResponseCount: Number(counts?.deleted ?? 0),
      checkedAt: new Date().toISOString()
    };
  }

  private async unknownFilters(manager: EntityManager, workspaceId: number, scope: ResetCodingScope,
                               kind: 'unit' | 'variable'): Promise<string[]> {
    const filters = kind === 'unit' ? scope.unitFilters : scope.variableFilters;
    if (!filters.length) return [];
    const responseJoin = kind === 'variable' ? 'JOIN response r ON r.unitid = u.id' : '';
    const match = kind === 'unit' ? 'u.name = candidate.value' : 'r.variableid = candidate.value';
    const unitScope = kind === 'variable' && scope.unitFilters.length ? 'AND u.name = ANY($3::text[])' : '';
    const rows = await manager.query<{ value: string }[]>(`
      SELECT candidate.value FROM unnest($2::text[]) AS candidate(value)
      WHERE NOT EXISTS (
        SELECT 1 FROM unit u JOIN booklet b ON b.id = u.bookletid
        JOIN persons p ON p.id = b.personid ${responseJoin}
        WHERE p.workspace_id = $1 AND ${match} ${unitScope}
      )`, unitScope ? [workspaceId, filters, scope.unitFilters] : [workspaceId, filters]);
    return rows.map(row => row.value);
  }
}
