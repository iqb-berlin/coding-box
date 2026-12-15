import User from '../../entities/user.entity';
import WorkspaceUser from '../../entities/workspace_user.entity';
import { ExternalCodingImportService } from './external-coding-import.service';
import { statusStringToNumber } from '../../utils/response-status-converter';

const createQueryBuilder = (result: unknown = []) => {
  const qb: Record<string, jest.Mock> = {};
  [
    'leftJoinAndSelect',
    'andWhere',
    'setParameters',
    'update',
    'set',
    'where'
  ].forEach(method => {
    qb[method] = jest.fn().mockReturnValue(qb);
  });
  qb.getMany = jest.fn().mockResolvedValue(result);
  qb.execute = jest.fn().mockResolvedValue({ affected: 1 });
  return qb;
};

describe('ExternalCodingImportService', () => {
  it('previews valid matches after invalid, empty and unmatched coding-list rows without writing', async () => {
    const query = createQueryBuilder();
    query.getMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{
      id: 1,
      unit: { name: 'U', alias: 'A', booklet: { person: { login: 'L' } } },
      code_v1: 0,
      score_v1: 0,
      status_v1: null
    }]);
    const repository = { createQueryBuilder: jest.fn().mockReturnValue(query) };
    const service = new ExternalCodingImportService(
      repository as never, {} as never, {} as never, {} as never, {} as never, {} as never
    );
    jest.spyOn(service as unknown as {
      validateCodeAgainstScheme: () => Promise<unknown>;
    }, 'validateCodeAgainstScheme').mockResolvedValue({ isValid: true, score: 2, status: 'CODING_COMPLETE' });
    const csv = [
      'unit_key,variable_id,person_login,code',
      'U,v,L,invalid', 'U,v,L,', 'U,v,missing,1', 'U,v,L,1'
    ].join('\n');
    const result = await service.importExternalCoding(17, {
      file: Buffer.from(csv).toString('base64'), previewOnly: true
    });

    expect(result).toMatchObject({
      processedRows: 4,
      updatedRows: 1,
      affectedRows: [{
        variableId: 'v', unitAlias: 'A', personLogin: 'L', originalCode: 0, updatedCode: 1
      }]
    });
    expect(result.errors).toEqual([
      expect.stringContaining('Ungültiger Code'),
      expect.stringContaining('person_login=missing'),
      expect.stringContaining('1 Zeile ohne Kodierungswerte')
    ]);
    expect(query.getMany).toHaveBeenCalledTimes(2);
    expect(query.update).not.toHaveBeenCalled();
  });

  it('updates responses and manual freshness in one transaction', async () => {
    const selectQuery = createQueryBuilder([{
      id: 99,
      status_v2: null,
      code_v2: null,
      score_v2: null,
      unit: { id: 7, name: 'UNIT', alias: 'UNIT' }
    }]);
    const updateQuery = createQueryBuilder();
    const transactionalResponseRepository = {
      createQueryBuilder: jest.fn()
        .mockReturnValueOnce(selectQuery)
        .mockReturnValueOnce(updateQuery)
    };
    const queryRunner = {
      connect: jest.fn().mockResolvedValue(undefined),
      startTransaction: jest.fn().mockResolvedValue(undefined),
      commitTransaction: jest.fn().mockResolvedValue(undefined),
      rollbackTransaction: jest.fn().mockResolvedValue(undefined),
      release: jest.fn().mockResolvedValue(undefined),
      manager: {
        query: jest.fn().mockResolvedValue([]),
        findOne: jest.fn(async entity => {
          if (entity === User) return { id: 7, isAdmin: false };
          if (entity === WorkspaceUser) return { userId: 7, accessLevel: 3 };
          return null;
        }),
        getRepository: jest.fn().mockReturnValue(transactionalResponseRepository)
      }
    };
    const responseRepository = {
      manager: {
        dataSource: {
          createQueryRunner: jest.fn().mockReturnValue(queryRunner)
        }
      }
    };
    const cacheService = {
      delete: jest.fn().mockResolvedValue(undefined),
      incr: jest.fn().mockResolvedValue(1)
    };
    const codingFreshnessService = {
      markManualCodingCurrent: jest.fn().mockResolvedValue(undefined)
    };
    const service = new ExternalCodingImportService(
      responseRepository as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      cacheService as never,
      codingFreshnessService as never
    );
    jest.spyOn(service as unknown as {
      validateCodeAgainstScheme: () => Promise<unknown>;
    }, 'validateCodeAgainstScheme')
      .mockResolvedValue({
        isValid: true,
        score: 1,
        status: 'CODING_COMPLETE'
      });

    const result = await service.importExternalCoding(17, {
      file: Buffer.from('unit_key,variable_id,code\nUNIT,VAR,1\n').toString('base64'),
      fileName: 'coding.csv',
      previewOnly: false
    }, undefined, 7);

    expect(result.updatedRows).toBe(1);
    expect(queryRunner.startTransaction).toHaveBeenCalledWith('READ COMMITTED');
    expect(queryRunner.manager.query).toHaveBeenCalledWith(
      expect.stringContaining('pg_advisory_xact_lock'),
      [expect.any(Number), 17]
    );
    expect(updateQuery.set).toHaveBeenCalledWith({
      status_v2: statusStringToNumber('CODING_COMPLETE'),
      code_v2: 1,
      score_v2: 1,
      autocoder_invalidated_version: null
    });
    expect(codingFreshnessService.markManualCodingCurrent).toHaveBeenCalledWith(
      17,
      [99],
      { clearCoveredReviewJobs: true, manager: queryRunner.manager }
    );
    expect(queryRunner.manager.query.mock.invocationCallOrder[0])
      .toBeLessThan(updateQuery.set.mock.invocationCallOrder[0]);
    expect(queryRunner.manager.query.mock.invocationCallOrder[0])
      .toBeLessThan(codingFreshnessService.markManualCodingCurrent.mock.invocationCallOrder[0]);
    expect(queryRunner.commitTransaction).toHaveBeenCalled();
    expect(queryRunner.rollbackTransaction).not.toHaveBeenCalled();
    expect(queryRunner.release).toHaveBeenCalled();
    expect(cacheService.incr).toHaveBeenCalledWith('coding_incomplete_variables_version:17');
    expect(cacheService.delete).toHaveBeenCalledWith('coding_incomplete_variables_v9:17');
    expect(cacheService.delete).toHaveBeenCalledWith('coding_incomplete_variables_scope_v2:17');
  });

  it('imports DERIVE_ERROR without turning it into completed false coding', async () => {
    const selectQuery = createQueryBuilder([{
      id: 550,
      status_v1: statusStringToNumber('DERIVE_ERROR'),
      status_v2: null,
      code_v1: null,
      code_v2: null,
      score_v1: null,
      score_v2: null,
      unit: { id: 7, name: 'UNIT', alias: 'UNIT' }
    }]);
    const updateQuery = createQueryBuilder();
    const transactionalResponseRepository = {
      createQueryBuilder: jest.fn()
        .mockReturnValueOnce(selectQuery)
        .mockReturnValueOnce(updateQuery)
    };
    const queryRunner = {
      connect: jest.fn().mockResolvedValue(undefined),
      startTransaction: jest.fn().mockResolvedValue(undefined),
      commitTransaction: jest.fn().mockResolvedValue(undefined),
      rollbackTransaction: jest.fn().mockResolvedValue(undefined),
      release: jest.fn().mockResolvedValue(undefined),
      manager: {
        query: jest.fn().mockResolvedValue([]),
        findOne: jest.fn(async entity => {
          if (entity === User) return { id: 7, isAdmin: false };
          if (entity === WorkspaceUser) return { userId: 7, accessLevel: 3 };
          return null;
        }),
        getRepository: jest.fn().mockReturnValue(transactionalResponseRepository)
      }
    };
    const responseRepository = {
      manager: {
        dataSource: {
          createQueryRunner: jest.fn().mockReturnValue(queryRunner)
        }
      }
    };
    const cacheService = {
      delete: jest.fn().mockResolvedValue(undefined),
      incr: jest.fn().mockResolvedValue(1)
    };
    const codingFreshnessService = {
      markManualCodingCurrent: jest.fn().mockResolvedValue(undefined)
    };
    const service = new ExternalCodingImportService(
      responseRepository as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      cacheService as never,
      codingFreshnessService as never
    );
    jest.spyOn(service as unknown as {
      validateCodeAgainstScheme: () => Promise<unknown>;
    }, 'validateCodeAgainstScheme')
      .mockResolvedValue({
        isValid: false,
        score: null,
        status: 'CODING_INCOMPLETE'
      });

    const result = await service.importExternalCoding(17, {
      file: Buffer.from('unit_key,variable_id,status\nUNIT,VAR,DERIVE_ERROR\n').toString('base64'),
      fileName: 'coding.csv',
      previewOnly: false
    }, undefined, 7);

    expect(result.updatedRows).toBe(1);
    expect(updateQuery.set).toHaveBeenCalledWith({
      status_v2: statusStringToNumber('DERIVE_ERROR'),
      code_v2: null,
      score_v2: null,
      autocoder_invalidated_version: null
    });
    expect(result.affectedRows[0]).toMatchObject({
      originalCodedStatus: 'DERIVE_ERROR',
      originalCode: null,
      originalScore: null,
      updatedCodedStatus: 'DERIVE_ERROR',
      updatedCode: null,
      updatedScore: null
    });
    expect(updateQuery.set).not.toHaveBeenCalledWith(expect.objectContaining({
      status_v2: statusStringToNumber('CODING_COMPLETE'),
      code_v2: 0
    }));
  });

  it('imports unversioned codes from coding-list exports that also contain status_v1', async () => {
    const selectQuery = createQueryBuilder([{
      id: 551,
      status_v1: statusStringToNumber('CODING_INCOMPLETE'),
      status_v2: null,
      code_v2: null,
      score_v2: null,
      unit: { id: 7, name: 'UNIT', alias: 'UNIT' }
    }]);
    const updateQuery = createQueryBuilder();
    const transactionalResponseRepository = {
      createQueryBuilder: jest.fn()
        .mockReturnValueOnce(selectQuery)
        .mockReturnValueOnce(updateQuery)
    };
    const queryRunner = {
      connect: jest.fn().mockResolvedValue(undefined),
      startTransaction: jest.fn().mockResolvedValue(undefined),
      commitTransaction: jest.fn().mockResolvedValue(undefined),
      rollbackTransaction: jest.fn().mockResolvedValue(undefined),
      release: jest.fn().mockResolvedValue(undefined),
      manager: {
        query: jest.fn().mockResolvedValue([]),
        findOne: jest.fn(async entity => {
          if (entity === User) return { id: 7, isAdmin: false };
          if (entity === WorkspaceUser) return { userId: 7, accessLevel: 3 };
          return null;
        }),
        getRepository: jest.fn().mockReturnValue(transactionalResponseRepository)
      }
    };
    const responseRepository = {
      manager: {
        dataSource: {
          createQueryRunner: jest.fn().mockReturnValue(queryRunner)
        }
      }
    };
    const cacheService = {
      delete: jest.fn().mockResolvedValue(undefined),
      incr: jest.fn().mockResolvedValue(1)
    };
    const codingFreshnessService = {
      markManualCodingCurrent: jest.fn().mockResolvedValue(undefined)
    };
    const service = new ExternalCodingImportService(
      responseRepository as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      cacheService as never,
      codingFreshnessService as never
    );
    jest.spyOn(service as unknown as {
      validateCodeAgainstScheme: (
        unit: unknown,
        variableId: string,
        code: number | null
      ) => Promise<unknown>;
    }, 'validateCodeAgainstScheme')
      .mockImplementation(async (_unit, _variableId, code) => ({
        isValid: code === 1,
        score: code === 1 ? 2 : null,
        status: code === 1 ? 'CODING_COMPLETE' : 'CODING_INCOMPLETE'
      }));

    const result = await service.importExternalCoding(17, {
      file: Buffer.from(
        'unit_key,variable_id,variable_page,variable_anchor,status_v1,code\n' +
        'UNIT,VAR,0,VAR,CODING_INCOMPLETE,1\n'
      ).toString('base64'),
      fileName: 'coding.csv',
      previewOnly: false
    }, undefined, 7);

    expect(result.updatedRows).toBe(1);
    expect(updateQuery.set).toHaveBeenCalledWith({
      status_v2: statusStringToNumber('CODING_COMPLETE'),
      code_v2: 1,
      score_v2: 2,
      autocoder_invalidated_version: null
    });
  });

  it('prefers coding scheme aliases over colliding technical ids when validating imported codes', async () => {
    const service = new ExternalCodingImportService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { delete: jest.fn().mockResolvedValue(undefined) } as never,
      { markManualCodingCurrent: jest.fn().mockResolvedValue(undefined) } as never
    );
    jest.spyOn(service as unknown as {
      getCodingSchemeForUnit: () => Promise<unknown>;
    }, 'getCodingSchemeForUnit')
      .mockResolvedValue({
        variableCodings: [
          {
            id: '04',
            alias: '02',
            codes: [{ id: 4, score: 99 }]
          },
          {
            id: '07',
            alias: '04',
            codes: [{ id: 4, score: 4 }]
          }
        ]
      });

    const result = await (service as unknown as {
      validateCodeAgainstScheme: (
        unit: unknown,
        variableId: string,
        code: number | null
      ) => Promise<{ isValid: boolean; score: number | null; status: string }>;
    }).validateCodeAgainstScheme(
      { id: 1, name: 'DHB003', alias: 'DHB003' },
      '04',
      4
    );

    expect(result).toEqual({
      isValid: true,
      score: 4,
      status: 'CODING_COMPLETE'
    });
  });

  it.each([
    {
      caseName: 'accepts an explicitly null score',
      codeDefinition: { id: 4, score: null },
      expected: {
        isValid: true,
        score: null,
        status: 'CODING_COMPLETE'
      }
    },
    {
      caseName: 'rejects a missing score property',
      codeDefinition: { id: 4 },
      expected: {
        isValid: false,
        score: null,
        status: 'CODING_INCOMPLETE',
        reason: "Code '4' definiert im Kodierschema für Variable '04' keinen gültigen Score."
      }
    }
  ])('$caseName in a matching code definition', async ({
    codeDefinition,
    expected
  }) => {
    const service = new ExternalCodingImportService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { delete: jest.fn().mockResolvedValue(undefined) } as never,
      { markManualCodingCurrent: jest.fn().mockResolvedValue(undefined) } as never
    );
    jest.spyOn(service as unknown as {
      getCodingSchemeForUnit: () => Promise<unknown>;
    }, 'getCodingSchemeForUnit')
      .mockResolvedValue({
        variableCodings: [
          {
            id: '04',
            codes: [codeDefinition]
          }
        ]
      });

    const result = await (service as unknown as {
      validateCodeAgainstScheme: (
        unit: unknown,
        variableId: string,
        code: number | null
      ) => Promise<{
        isValid: boolean;
        score: number | null;
        status: string;
        reason?: string;
      }>;
    }).validateCodeAgainstScheme(
      { id: 1, name: 'DHB003', alias: 'DHB003' },
      '04',
      4
    );

    expect(result).toEqual(expected);
  });

  it('rejects unchanged coding-list exports with status_v1 as coding lists, not coding-results', async () => {
    const service = new ExternalCodingImportService(
      { manager: { dataSource: {} } } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { delete: jest.fn().mockResolvedValue(undefined) } as never,
      { markManualCodingCurrent: jest.fn().mockResolvedValue(undefined) } as never
    );

    const result = await service.importExternalCoding(17, {
      file: Buffer.from(
        'unit_key,unit_alias,person_login,person_code,person_group,booklet_name,variable_id,variable_page,variable_anchor,status_v1,url\n' +
        'UNIT,UNIT,login,code,group,BOOKLET,VAR,0,VAR,CODING_INCOMPLETE,https://example.test/replay\n'
      ).toString('base64'),
      fileName: 'coding.csv',
      previewOnly: false
    }, undefined, 7);

    expect(result).toMatchObject({
      processedRows: 1,
      updatedRows: 0,
      affectedRows: []
    });
    expect(result.errors).toEqual([
      'Die Datei wurde als Kodierliste erkannt, enthält aber keine importierbaren Kodierungsspalten.',
      'Bitte ergänzen Sie mindestens eine der Spalten code, score oder status.'
    ]);
  });

  it('rolls back and fails the import when manual freshness cannot be finalized', async () => {
    const selectQuery = createQueryBuilder([{
      id: 99,
      status_v2: null,
      code_v2: null,
      score_v2: null,
      unit: { id: 7, name: 'UNIT', alias: 'UNIT' }
    }]);
    const updateQuery = createQueryBuilder();
    const transactionalResponseRepository = {
      createQueryBuilder: jest.fn()
        .mockReturnValueOnce(selectQuery)
        .mockReturnValueOnce(updateQuery)
    };
    const queryRunner = {
      connect: jest.fn().mockResolvedValue(undefined),
      startTransaction: jest.fn().mockResolvedValue(undefined),
      commitTransaction: jest.fn().mockResolvedValue(undefined),
      rollbackTransaction: jest.fn().mockResolvedValue(undefined),
      release: jest.fn().mockResolvedValue(undefined),
      manager: {
        query: jest.fn().mockResolvedValue([]),
        findOne: jest.fn(async entity => {
          if (entity === User) return { id: 7, isAdmin: false };
          if (entity === WorkspaceUser) return { userId: 7, accessLevel: 3 };
          return null;
        }),
        getRepository: jest.fn().mockReturnValue(transactionalResponseRepository)
      }
    };
    const responseRepository = {
      manager: {
        dataSource: {
          createQueryRunner: jest.fn().mockReturnValue(queryRunner)
        }
      }
    };
    const codingFreshnessService = {
      markManualCodingCurrent: jest.fn().mockRejectedValue(new Error('freshness failed'))
    };
    const service = new ExternalCodingImportService(
      responseRepository as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { delete: jest.fn().mockResolvedValue(undefined) } as never,
      codingFreshnessService as never
    );
    jest.spyOn(service as unknown as {
      validateCodeAgainstScheme: () => Promise<unknown>;
    }, 'validateCodeAgainstScheme')
      .mockResolvedValue({
        isValid: true,
        score: 1,
        status: 'CODING_COMPLETE'
      });

    await expect(service.importExternalCoding(17, {
      file: Buffer.from('unit_key,variable_id,code\nUNIT,VAR,1\n').toString('base64'),
      fileName: 'coding.csv',
      previewOnly: false
    }, undefined, 7)).rejects.toThrow('freshness failed');

    expect(queryRunner.rollbackTransaction).toHaveBeenCalled();
    expect(queryRunner.commitTransaction).not.toHaveBeenCalled();
    expect(queryRunner.release).toHaveBeenCalled();
  });
});
