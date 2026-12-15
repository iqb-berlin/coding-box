import {
  Repository, DeleteResult, In
} from 'typeorm';
import { WorkspaceResponseValidationService } from './workspace-response-validation.service';
import FileUpload from '../../entities/file_upload.entity';
import { ResponseEntity } from '../../entities/response.entity';
import { Unit } from '../../entities/unit.entity';
import Persons from '../../entities/persons.entity';
import { Booklet } from '../../entities/booklet.entity';
import Workspace from '../../entities/workspace.entity';
import { JournalService } from '../shared/journal.service';

function enableDeletionTransactions(repository: Repository<ResponseEntity>): void {
  Object.assign(repository, {
    manager: { ...repository.manager, transaction: jest.fn(async callback => callback({ getRepository: () => repository })) }
  });
}

describe('WorkspaceResponseValidationService.validateVariables', () => {
  const makeUnitXml = (
    unitId: string,
    variables: Array<{ id?: string; alias?: string; type?: string }>
  ): Buffer => {
    const variablesXml = variables
      .map(v => {
        const attrs = [
          v.id ? `id="${v.id}"` : '',
          v.alias ? `alias="${v.alias}"` : '',
          `type="${v.type || 'string'}"`
        ]
          .filter(Boolean)
          .join(' ');
        return `<Variable ${attrs} />`;
      })
      .join('');

    return Buffer.from(
      '<?xml version="1.0" encoding="utf-8"?>' +
        '<Unit>' +
        `<Metadata><Id>${unitId}</Id></Metadata>` +
        `<BaseVariables>${variablesXml}</BaseVariables>` +
        '</Unit>'
    );
  };

  const makeQueryBuilder = (units: Unit[]) => ({
    innerJoin: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue(units),
    getRawMany: jest.fn().mockResolvedValue(units.map(u => ({ unit_id: u.id })))
  });

  it.each([
    {
      key: 'A1', value: 'abc', undefinedCount: 0, invalid: 1
    },
    {
      key: 'V1', value: 'abc', undefinedCount: 0, invalid: 1
    },
    {
      key: 'A1', value: '17', undefinedCount: 0, invalid: 0
    },
    {
      key: 'V1', value: '17', undefinedCount: 0, invalid: 0
    },
    {
      key: 'X1', value: 'abc', undefinedCount: 1, invalid: 0
    }
  ])('compares definition and type checks for $key and $value', async ({
    key, value, undefinedCount, invalid
  }) => {
    const data = makeUnitXml('UNIT1', [{ id: 'V1', alias: 'A1', type: 'integer' }]);
    const service = new WorkspaceResponseValidationService(
      {
        find: jest.fn().mockResolvedValue([{
          id: 100, unitid: 10, variableid: key, value, status: 3
        }])
      } as unknown as Repository<ResponseEntity>,
      { createQueryBuilder: jest.fn().mockReturnValue(makeQueryBuilder([{ id: 10, name: 'UNIT1' } as Unit])) } as unknown as Repository<Unit>,
      { find: jest.fn().mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }]) } as unknown as Repository<Persons>,
      {} as Repository<Booklet>,
      { find: jest.fn().mockResolvedValue([{ data }]) } as unknown as Repository<FileUpload>
    );
    const defs = await service.validateVariables(1, 1, 10);
    const types = await service.validateVariableTypes(1, 1, 10);
    expect(defs.total).toBe(undefinedCount);
    expect(types.total).toBe(invalid);
    if (invalid) expect(types.data[0].errorReason).toContain('integer');
  });

  it('scans bounded response pages while counting findings beyond the requested page', async () => {
    const persons = { find: jest.fn().mockResolvedValue([{ id: 1 }]) };
    const units = makeQueryBuilder([{ id: 10, name: 'UNIT1' } as Unit]);
    const makeResponse = (id: number) => ({
      id, unitid: 10, variableid: 'UNKNOWN', value: 'x'
    });
    const responses = {
      find: jest.fn()
        .mockResolvedValueOnce(Array.from({ length: 1000 }, (_, index) => makeResponse(index + 1)))
        .mockResolvedValueOnce([makeResponse(1001)])
    };
    const files = { find: jest.fn().mockResolvedValue([{ data: makeUnitXml('UNIT1', []) }]) };
    const service = new WorkspaceResponseValidationService(
      responses as never,
      { createQueryBuilder: () => units } as never,
      persons as never,
      {} as never,
      files as never
    );

    await expect(service.validateVariables(1, 1001, 1)).resolves.toMatchObject({
      total: 1001,
      data: [{ responseId: 1001 }],
      summary: { variableNotDefinedInUnit: 1001 }
    });
    expect(persons.find).toHaveBeenCalledWith(expect.objectContaining({ select: { id: true } }));
    expect(responses.find).toHaveBeenNthCalledWith(2, expect.objectContaining({
      where: {
        unitid: In([10]),
        id: expect.objectContaining({
          type: 'raw',
          objectLiteralParameters: { unitId: 10, responseId: 1000 }
        })
      },
      order: { unitid: 'ASC', id: 'ASC' },
      take: 1000
    }));
  });

  it('accepts response variableid matching variable alias in unit xml', async () => {
    const filesRepository = {
      find: jest.fn().mockResolvedValue([
        {
          data: makeUnitXml('UNIT1', [
            { id: 'V1', alias: 'A1', type: 'string' }
          ])
        } as unknown as FileUpload
      ])
    } as unknown as Repository<FileUpload>;

    const personsRepository = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;

    const unitRepository = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue(
          makeQueryBuilder([{ id: 10, name: 'UNIT1' } as unknown as Unit])
        )
    } as unknown as Repository<Unit>;

    const responseRepository = {
      find: jest.fn().mockResolvedValue([
        {
          id: 100,
          unitid: 10,
          variableid: 'A1',
          value: 'x',
          unit: {
            id: 10,
            name: 'UNIT1'
          } as unknown as Unit
        } as unknown as ResponseEntity
      ])
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepository,
      unitRepository,
      personsRepository,
      {} as unknown as Repository<Booklet>,
      filesRepository
    );

    const result = await service.validateVariables(1, 1, 10);
    expect(result.total).toBe(0);
    expect(result.data).toEqual([]);
  });

  it('accepts response variableid matching variable id when alias does not match', async () => {
    const filesRepository = {
      find: jest.fn().mockResolvedValue([
        {
          data: makeUnitXml('UNIT1', [
            { id: 'V1', alias: 'A1', type: 'string' }
          ])
        } as unknown as FileUpload
      ])
    } as unknown as Repository<FileUpload>;

    const personsRepository = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;

    const unitRepository = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue(
          makeQueryBuilder([{ id: 10, name: 'UNIT1' } as unknown as Unit])
        )
    } as unknown as Repository<Unit>;

    const responseRepository = {
      find: jest.fn().mockResolvedValue([
        {
          id: 100,
          unitid: 10,
          variableid: 'V1',
          value: 'x',
          unit: {
            id: 10,
            name: 'UNIT1'
          } as unknown as Unit
        } as unknown as ResponseEntity
      ])
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepository,
      unitRepository,
      personsRepository,
      {} as unknown as Repository<Booklet>,
      filesRepository
    );

    const result = await service.validateVariables(1, 1, 10);
    expect(result.total).toBe(0);
    expect(result.data).toEqual([]);
  });

  it('matches unit XML by uploaded file id when metadata id differs', async () => {
    const filesRepository = {
      find: jest.fn().mockResolvedValue([
        {
          file_id: 'UNIT1',
          filename: 'UNIT1.xml',
          data: makeUnitXml('UNIT-FROM-METADATA', [
            { id: 'V1', alias: 'A1', type: 'string' }
          ])
        } as unknown as FileUpload
      ])
    } as unknown as Repository<FileUpload>;

    const personsRepository = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;

    const unitRepository = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue(
          makeQueryBuilder([{ id: 10, name: 'UNIT1' } as unknown as Unit])
        )
    } as unknown as Repository<Unit>;

    const responseRepository = {
      find: jest.fn().mockResolvedValue([
        {
          id: 100,
          unitid: 10,
          variableid: 'A1',
          value: 'x',
          unit: {
            id: 10,
            name: 'UNIT1'
          } as unknown as Unit
        } as unknown as ResponseEntity
      ])
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepository,
      unitRepository,
      personsRepository,
      {} as unknown as Repository<Booklet>,
      filesRepository
    );

    const result = await service.validateVariables(1, 1, 10);
    expect(result.total).toBe(0);
    expect(result.data).toEqual([]);
  });

  it('flags response as invalid when variable is neither alias nor id in unit xml', async () => {
    const filesRepository = {
      find: jest.fn().mockResolvedValue([
        {
          data: makeUnitXml('UNIT1', [
            { id: 'V1', alias: 'A1', type: 'string' }
          ])
        } as unknown as FileUpload
      ])
    } as unknown as Repository<FileUpload>;

    const personsRepository = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;

    const unitRepository = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue(
          makeQueryBuilder([{ id: 10, name: 'UNIT1' } as unknown as Unit])
        )
    } as unknown as Repository<Unit>;

    const responseRepository = {
      find: jest.fn().mockResolvedValue([
        {
          id: 100,
          unitid: 10,
          variableid: 'UNKNOWN',
          value: 'x',
          unit: {
            id: 10,
            name: 'UNIT1'
          } as unknown as Unit
        } as unknown as ResponseEntity
      ])
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepository,
      unitRepository,
      personsRepository,
      {} as unknown as Repository<Booklet>,
      filesRepository
    );

    const result = await service.validateVariables(1, 1, 10);
    expect(result.total).toBe(1);
    expect(result.data[0]).toMatchObject({
      fileName: 'UNIT1',
      variableId: 'UNKNOWN',
      responseId: 100,
      errorReason: 'Variable not defined in unit',
      errorCode: 'VARIABLE_NOT_DEFINED_IN_UNIT'
    });
    expect(result.summary).toEqual({
      unitFileNotFound: 0,
      variableNotDefinedInUnit: 1
    });
  });

  it('ignores undefined variable placeholders when their value is missing', async () => {
    const filesRepository = {
      find: jest.fn().mockResolvedValue([
        {
          data: makeUnitXml('UNIT1', [
            { id: 'V1', alias: 'A1', type: 'string' }
          ])
        } as unknown as FileUpload
      ])
    } as unknown as Repository<FileUpload>;

    const personsRepository = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;

    const unitRepository = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue(
          makeQueryBuilder([{ id: 10, name: 'UNIT1' } as unknown as Unit])
        )
    } as unknown as Repository<Unit>;

    const responseRepository = {
      find: jest.fn().mockResolvedValue([
        {
          id: 100,
          unitid: 10,
          variableid: 'drop-list_1',
          value: '',
          unit: {
            id: 10,
            name: 'UNIT1'
          } as unknown as Unit
        } as unknown as ResponseEntity,
        {
          id: 101,
          unitid: 10,
          variableid: 'drop-list_2',
          value: '[]',
          unit: {
            id: 10,
            name: 'UNIT1'
          } as unknown as Unit
        } as unknown as ResponseEntity
      ])
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepository,
      unitRepository,
      personsRepository,
      {} as unknown as Repository<Booklet>,
      filesRepository
    );

    const result = await service.validateVariables(1, 1, 10);
    expect(result.total).toBe(0);
    expect(result.summary).toEqual({
      unitFileNotFound: 0,
      variableNotDefinedInUnit: 0
    });
  });

  it('separates missing unit files from undefined variables in the summary', async () => {
    const filesRepository = {
      find: jest.fn().mockResolvedValue([
        {
          file_id: 'UNIT1',
          filename: 'UNIT1.xml',
          data: makeUnitXml('UNIT1', [
            { id: 'V1', alias: 'A1', type: 'string' }
          ])
        } as unknown as FileUpload
      ])
    } as unknown as Repository<FileUpload>;

    const personsRepository = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;

    const unitRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(
        makeQueryBuilder([
          { id: 10, name: 'UNIT1' } as unknown as Unit,
          { id: 11, name: 'MISSING_UNIT' } as unknown as Unit,
          { id: 12, name: 'MISSING_EMPTY_UNIT' } as unknown as Unit
        ])
      )
    } as unknown as Repository<Unit>;

    const responseRepository = {
      find: jest.fn().mockResolvedValue([
        {
          id: 100,
          unitid: 10,
          variableid: 'UNKNOWN',
          value: 'x',
          unit: {
            id: 10,
            name: 'UNIT1'
          } as unknown as Unit
        } as unknown as ResponseEntity,
        {
          id: 101,
          unitid: 11,
          variableid: 'A1',
          value: 'y',
          unit: {
            id: 11,
            name: 'MISSING_UNIT'
          } as unknown as Unit
        } as unknown as ResponseEntity,
        {
          id: 102,
          unitid: 12,
          variableid: 'A1',
          value: '[]',
          unit: {
            id: 12,
            name: 'MISSING_EMPTY_UNIT'
          } as unknown as Unit
        } as unknown as ResponseEntity
      ])
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepository,
      unitRepository,
      personsRepository,
      {} as unknown as Repository<Booklet>,
      filesRepository
    );

    const result = await service.validateVariables(1, 1, 10);
    expect(result.total).toBe(3);
    expect(result.summary).toEqual({
      unitFileNotFound: 2,
      variableNotDefinedInUnit: 1
    });
    expect(result.data.map(item => item.errorCode)).toEqual([
      'VARIABLE_NOT_DEFINED_IN_UNIT',
      'UNIT_FILE_NOT_FOUND',
      'UNIT_FILE_NOT_FOUND'
    ]);
  });

  it('accepts response variableid matching alias for a no-value variable', async () => {
    const filesRepository = {
      find: jest.fn().mockResolvedValue([
        {
          data: makeUnitXml('UNIT1', [
            { id: 'V1', alias: 'A1', type: 'no-value' }
          ])
        } as unknown as FileUpload
      ])
    } as unknown as Repository<FileUpload>;

    const personsRepository = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;

    const unitRepository = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue(
          makeQueryBuilder([{ id: 10, name: 'UNIT1' } as unknown as Unit])
        )
    } as unknown as Repository<Unit>;

    const responseRepository = {
      find: jest.fn().mockResolvedValue([
        {
          id: 100,
          unitid: 10,
          variableid: 'A1',
          value: 'x',
          unit: {
            id: 10,
            name: 'UNIT1'
          } as unknown as Unit
        } as unknown as ResponseEntity
      ])
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepository,
      unitRepository,
      personsRepository,
      {} as unknown as Repository<Booklet>,
      filesRepository
    );

    const result = await service.validateVariables(1, 1, 10);
    expect(result.total).toBe(0);
    expect(result.data).toEqual([]);
  });

  it('accepts response variableid matching derived variable alias in unit xml', async () => {
    const filesRepository = {
      find: jest.fn().mockResolvedValue([
        {
          data: Buffer.from(
            '<?xml version="1.0" encoding="utf-8"?>' +
              '<Unit>' +
              '<Metadata><Id>UNIT1</Id></Metadata>' +
              '<BaseVariables></BaseVariables>' +
              '<DerivedVariables><Variable id="DV1" alias="DA1" type="string" /></DerivedVariables>' +
              '</Unit>'
          )
        } as unknown as FileUpload
      ])
    } as unknown as Repository<FileUpload>;

    const personsRepository = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;

    const unitRepository = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue(
          makeQueryBuilder([{ id: 10, name: 'UNIT1' } as unknown as Unit])
        )
    } as unknown as Repository<Unit>;

    const responseRepository = {
      find: jest.fn().mockResolvedValue([
        {
          id: 100,
          unitid: 10,
          variableid: 'DA1',
          value: 'x',
          unit: {
            id: 10,
            name: 'UNIT1'
          } as unknown as Unit
        } as unknown as ResponseEntity
      ])
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepository,
      unitRepository,
      personsRepository,
      {} as unknown as Repository<Booklet>,
      filesRepository
    );

    const result = await service.validateVariables(1, 1, 10);
    expect(result.total).toBe(0);
    expect(result.data).toEqual([]);
  });

  it('ignores units from exclusions in variable validation', async () => {
    const filesRepository = {
      find: jest.fn().mockResolvedValue([
        {
          data: makeUnitXml('UNIT1', [
            { id: 'V1', alias: 'A1', type: 'string' }
          ])
        } as unknown as FileUpload
      ])
    } as unknown as Repository<FileUpload>;

    const personsRepository = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;

    const unitRepository = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue(
          makeQueryBuilder([
            { id: 10, name: 'UNIT1', bookletid: 99 } as unknown as Unit
          ])
        )
    } as unknown as Repository<Unit>;

    const responseRepository = {
      find: jest.fn().mockResolvedValue([
        {
          id: 100,
          unitid: 10,
          variableid: 'UNKNOWN',
          value: 'x',
          unit: {
            id: 10,
            name: 'UNIT1'
          } as unknown as Unit
        } as unknown as ResponseEntity
      ])
    } as unknown as Repository<ResponseEntity>;

    const workspaceRepository = {
      findOne: jest.fn().mockResolvedValue({
        settings: {
          ignoredUnits: ['UNIT1']
        }
      } as unknown as Workspace)
    } as unknown as Repository<Workspace>;

    const service = new WorkspaceResponseValidationService(
      responseRepository,
      unitRepository,
      personsRepository,
      {} as unknown as Repository<Booklet>,
      filesRepository,
      workspaceRepository
    );

    const result = await service.validateVariables(1, 1, 10);
    expect(result.total).toBe(0);
    expect(result.data).toEqual([]);
  });
});

describe('WorkspaceResponseValidationService.validateVariableTypes', () => {
  const displayedStatus = 2;
  const valueChangedStatus = 3;

  const validateSingleVariableTypeResponse = async (
    responseValue: string | null,
    responseStatus: number,
    variable: {
      alias?: string;
      type?: string;
      multiple?: boolean;
      nullable?: boolean;
    } = {}
  ) => {
    const variableAlias = variable.alias || 'A1';
    const variableType = variable.type || 'integer';
    const multipleAttribute =
      typeof variable.multiple === 'boolean' ?
        ` multiple="${variable.multiple}"` :
        '';
    const nullableAttribute =
      typeof variable.nullable === 'boolean' ?
        ` nullable="${variable.nullable}"` :
        '';
    const unitXml = Buffer.from(
      `<Unit><Metadata><Id>U1</Id></Metadata><BaseVariables><Variable alias="${variableAlias}" type="${variableType}"${multipleAttribute}${nullableAttribute}/></BaseVariables></Unit>`
    );

    const filesRepo = {
      find: jest.fn().mockResolvedValue([{ data: unitXml }])
    } as unknown as Repository<FileUpload>;
    const personsRepo = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;
    const unitRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue({
          innerJoin: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          select: jest.fn().mockReturnThis(),
          orderBy: jest.fn().mockReturnThis(),
          getMany: jest.fn().mockResolvedValue([{ id: 10, name: 'U1' }])
        })
    } as unknown as Repository<Unit>;
    const responseRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          {
            id: 100,
            unitid: 10,
            variableid: variableAlias,
            value: responseValue,
            status: responseStatus,
            unit: { id: 10, name: 'U1' }
          }
        ])
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepo,
      unitRepo,
      personsRepo,
      {} as Repository<Booklet>,
      filesRepo
    );

    return service.validateVariableTypes(1, 1, 10);
  };

  it('reports an invalid array element without aborting validation when it cannot be converted to a string', async () => {
    const result = await validateSingleVariableTypeResponse('[{"toString":"label"}]', valueChangedStatus, { multiple: true });
    expect(result.data).toMatchObject([{ responseId: 100, expectedType: 'integer (array)' }]);
  });

  it('accepts valid string value', async () => {
    const makeUnitXml = (
      unitId: string,
      variables: Array<{ alias: string; type: string }>
    ): Buffer => {
      const vars = variables
        .map(v => `<Variable alias="${v.alias}" type="${v.type}"/>`)
        .join('');
      return Buffer.from(
        `<Unit><Metadata><Id>${unitId}</Id></Metadata><BaseVariables>${vars}</BaseVariables></Unit>`
      );
    };

    const filesRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          { data: makeUnitXml('U1', [{ alias: 'A1', type: 'string' }]) }
        ])
    } as unknown as Repository<FileUpload>;
    const personsRepo = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;
    const unitRepo = {
      createQueryBuilder: jest.fn().mockReturnValue({
        innerJoin: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([{ id: 10, name: 'U1' }])
      })
    } as unknown as Repository<Unit>;
    const responseRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          {
            id: 100,
            unitid: 10,
            variableid: 'A1',
            value: 'test',
            unit: { id: 10, name: 'U1' }
          }
        ])
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepo,
      unitRepo,
      personsRepo,
      {} as Repository<Booklet>,
      filesRepo
    );
    const result = await service.validateVariableTypes(1, 1, 10);
    expect(result.total).toBe(0);
  });

  it('flags invalid integer value', async () => {
    const makeUnitXml = (
      unitId: string,
      variables: Array<{ alias: string; type: string }>
    ): Buffer => {
      const vars = variables
        .map(v => `<Variable alias="${v.alias}" type="${v.type}"/>`)
        .join('');
      return Buffer.from(
        `<Unit><Metadata><Id>${unitId}</Id></Metadata><BaseVariables>${vars}</BaseVariables></Unit>`
      );
    };

    const filesRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          { data: makeUnitXml('U1', [{ alias: 'A1', type: 'integer' }]) }
        ])
    } as unknown as Repository<FileUpload>;
    const personsRepo = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;
    const unitRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue({
          innerJoin: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          select: jest.fn().mockReturnThis(),
          orderBy: jest.fn().mockReturnThis(),
          getMany: jest.fn().mockResolvedValue([{ id: 10, name: 'U1' }])
        })
    } as unknown as Repository<Unit>;
    const responseRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          {
            id: 100,
            unitid: 10,
            variableid: 'A1',
            value: 'abc',
            unit: { id: 10, name: 'U1' }
          }
        ])
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepo,
      unitRepo,
      personsRepo,
      {} as Repository<Booklet>,
      filesRepo
    );
    const result = await service.validateVariableTypes(1, 1, 10);
    expect(result.total).toBe(1);
    expect(result.data[0].errorReason).toContain('integer');
  });

  it('treats [] as missing value for non-multiple nullable variable', async () => {
    const makeUnitXml = (
      unitId: string,
      variables: Array<{
        alias: string;
        type: string;
        multiple?: boolean;
        nullable?: boolean;
      }>
    ): Buffer => {
      const vars = variables
        .map(v => {
          const multipleAttribute =
            typeof v.multiple === 'boolean' ? ` multiple="${v.multiple}"` : '';
          const nullableAttribute =
            typeof v.nullable === 'boolean' ? ` nullable="${v.nullable}"` : '';
          return `<Variable alias="${v.alias}" type="${v.type}"${multipleAttribute}${nullableAttribute}/>`;
        })
        .join('');
      return Buffer.from(
        `<Unit><Metadata><Id>${unitId}</Id></Metadata><BaseVariables>${vars}</BaseVariables></Unit>`
      );
    };

    const filesRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          { data: makeUnitXml('U1', [{ alias: 'A1', type: 'integer' }]) }
        ])
    } as unknown as Repository<FileUpload>;
    const personsRepo = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;
    const unitRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue({
          innerJoin: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          select: jest.fn().mockReturnThis(),
          orderBy: jest.fn().mockReturnThis(),
          getMany: jest.fn().mockResolvedValue([{ id: 10, name: 'U1' }])
        })
    } as unknown as Repository<Unit>;
    const responseRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          {
            id: 100,
            unitid: 10,
            variableid: 'A1',
            value: '[]',
            unit: { id: 10, name: 'U1' }
          }
        ])
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepo,
      unitRepo,
      personsRepo,
      {} as Repository<Booklet>,
      filesRepo
    );
    const result = await service.validateVariableTypes(1, 1, 10);
    expect(result.total).toBe(0);
  });

  it('flags [] as invalid when variable is non-multiple and nullable=false', async () => {
    const makeUnitXml = (
      unitId: string,
      variables: Array<{
        alias: string;
        type: string;
        multiple?: boolean;
        nullable?: boolean;
      }>
    ): Buffer => {
      const vars = variables
        .map(v => {
          const multipleAttribute =
            typeof v.multiple === 'boolean' ? ` multiple="${v.multiple}"` : '';
          const nullableAttribute =
            typeof v.nullable === 'boolean' ? ` nullable="${v.nullable}"` : '';
          return `<Variable alias="${v.alias}" type="${v.type}"${multipleAttribute}${nullableAttribute}/>`;
        })
        .join('');
      return Buffer.from(
        `<Unit><Metadata><Id>${unitId}</Id></Metadata><BaseVariables>${vars}</BaseVariables></Unit>`
      );
    };

    const filesRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          {
            data: makeUnitXml('U1', [
              {
                alias: 'A1',
                type: 'integer',
                nullable: false
              }
            ])
          }
        ])
    } as unknown as Repository<FileUpload>;
    const personsRepo = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;
    const unitRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue({
          innerJoin: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          select: jest.fn().mockReturnThis(),
          orderBy: jest.fn().mockReturnThis(),
          getMany: jest.fn().mockResolvedValue([{ id: 10, name: 'U1' }])
        })
    } as unknown as Repository<Unit>;
    const responseRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          {
            id: 100,
            unitid: 10,
            variableid: 'A1',
            value: '[]',
            unit: { id: 10, name: 'U1' }
          }
        ])
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepo,
      unitRepo,
      personsRepo,
      {} as Repository<Booklet>,
      filesRepo
    );
    const result = await service.validateVariableTypes(1, 1, 10);
    expect(result.total).toBe(1);
    expect(result.data[0].errorReason).toContain('nullable=false');
  });

  it('allows null value for DISPLAYED variable with nullable=false', async () => {
    const result = await validateSingleVariableTypeResponse(
      null,
      displayedStatus,
      { nullable: false }
    );

    expect(result.total).toBe(0);
  });

  it('allows empty value for DISPLAYED variable with nullable=false', async () => {
    const result = await validateSingleVariableTypeResponse(
      '',
      displayedStatus,
      { nullable: false }
    );

    expect(result.total).toBe(0);
  });

  it('flags null value for VALUE_CHANGED variable with nullable=false', async () => {
    const result = await validateSingleVariableTypeResponse(
      null,
      valueChangedStatus,
      { nullable: false }
    );

    expect(result.total).toBe(1);
    expect(result.data[0].errorReason).toContain('nullable=false');
  });

  it('validates present DISPLAYED value against declared type', async () => {
    const result = await validateSingleVariableTypeResponse(
      'abc',
      displayedStatus,
      { nullable: false }
    );

    expect(result.total).toBe(1);
    expect(result.data[0].errorReason).toContain('integer');
  });

  it('accepts [] for multiple=true variable', async () => {
    const makeUnitXml = (
      unitId: string,
      variables: Array<{
        alias: string;
        type: string;
        multiple?: boolean;
        nullable?: boolean;
      }>
    ): Buffer => {
      const vars = variables
        .map(v => {
          const multipleAttribute =
            typeof v.multiple === 'boolean' ? ` multiple="${v.multiple}"` : '';
          const nullableAttribute =
            typeof v.nullable === 'boolean' ? ` nullable="${v.nullable}"` : '';
          return `<Variable alias="${v.alias}" type="${v.type}"${multipleAttribute}${nullableAttribute}/>`;
        })
        .join('');
      return Buffer.from(
        `<Unit><Metadata><Id>${unitId}</Id></Metadata><BaseVariables>${vars}</BaseVariables></Unit>`
      );
    };

    const filesRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          {
            data: makeUnitXml('U1', [
              {
                alias: 'A1',
                type: 'integer',
                multiple: true
              }
            ])
          }
        ])
    } as unknown as Repository<FileUpload>;
    const personsRepo = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;
    const unitRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue({
          innerJoin: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          select: jest.fn().mockReturnThis(),
          orderBy: jest.fn().mockReturnThis(),
          getMany: jest.fn().mockResolvedValue([{ id: 10, name: 'U1' }])
        })
    } as unknown as Repository<Unit>;
    const responseRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          {
            id: 100,
            unitid: 10,
            variableid: 'A1',
            value: '[]',
            unit: { id: 10, name: 'U1' }
          }
        ])
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepo,
      unitRepo,
      personsRepo,
      {} as Repository<Booklet>,
      filesRepo
    );
    const result = await service.validateVariableTypes(1, 1, 10);
    expect(result.total).toBe(0);
  });

  it('accepts valid boolean value', async () => {
    const makeUnitXml = (
      unitId: string,
      variables: Array<{ alias: string; type: string }>
    ): Buffer => {
      const vars = variables
        .map(v => `<Variable alias="${v.alias}" type="${v.type}"/>`)
        .join('');
      return Buffer.from(
        `<Unit><Metadata><Id>${unitId}</Id></Metadata><BaseVariables>${vars}</BaseVariables></Unit>`
      );
    };

    const filesRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          { data: makeUnitXml('U1', [{ alias: 'A1', type: 'boolean' }]) }
        ])
    } as unknown as Repository<FileUpload>;
    const personsRepo = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;
    const unitRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue({
          innerJoin: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          select: jest.fn().mockReturnThis(),
          orderBy: jest.fn().mockReturnThis(),
          getMany: jest.fn().mockResolvedValue([{ id: 10, name: 'U1' }])
        })
    } as unknown as Repository<Unit>;
    const responseRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          {
            id: 100,
            unitid: 10,
            variableid: 'A1',
            value: 'true',
            unit: { id: 10, name: 'U1' }
          }
        ])
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepo,
      unitRepo,
      personsRepo,
      {} as Repository<Booklet>,
      filesRepo
    );
    const result = await service.validateVariableTypes(1, 1, 10);
    expect(result.total).toBe(0);
  });

  it('flags value not matching multiple array type', async () => {
    const makeUnitXml = (
      unitId: string,
      variables: Array<{ alias: string; type: string; multiple?: boolean }>
    ): Buffer => {
      const vars = variables
        .map(
          v => `<Variable alias="${v.alias}" type="${v.type}" multiple="${v.multiple}"/>`
        )
        .join('');
      return Buffer.from(
        `<Unit><Metadata><Id>${unitId}</Id></Metadata><BaseVariables>${vars}</BaseVariables></Unit>`
      );
    };

    const filesRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          {
            data: makeUnitXml('U1', [
              { alias: 'A1', type: 'string', multiple: true }
            ])
          }
        ])
    } as unknown as Repository<FileUpload>;
    const personsRepo = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;
    const unitRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue({
          innerJoin: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          select: jest.fn().mockReturnThis(),
          orderBy: jest.fn().mockReturnThis(),
          getMany: jest.fn().mockResolvedValue([{ id: 10, name: 'U1' }])
        })
    } as unknown as Repository<Unit>;
    const responseRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          {
            id: 100,
            unitid: 10,
            variableid: 'A1',
            value: 'not-json',
            unit: { id: 10, name: 'U1' }
          }
        ])
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepo,
      unitRepo,
      personsRepo,
      {} as Repository<Booklet>,
      filesRepo
    );
    const result = await service.validateVariableTypes(1, 1, 10);
    expect(result.total).toBe(1);
    expect(result.data[0].errorReason).toContain('array');
  });
});

describe('WorkspaceResponseValidationService.validateDuplicateResponses', () => {
  it('returns empty result when no duplicates exist', async () => {
    const personsRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          {
            id: 1, workspace_id: 1, consider: true, login: 'user1'
          }
        ])
    } as unknown as Repository<Persons>;
    const bookletRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          { id: 20, personid: 1, bookletinfo: { name: 'B1' } }
        ])
    } as unknown as Repository<Booklet>;
    const unitRepo = {
      find: jest.fn().mockResolvedValue([{ id: 10, name: 'U1', bookletid: 20 }])
    } as unknown as Repository<Unit>;
    const responseRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          {
            id: 100, unitid: 10, variableid: 'A1', value: 'x'
          }
        ])
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepo,
      unitRepo,
      personsRepo,
      bookletRepo,
      {} as Repository<FileUpload>
    );
    const result = await service.validateDuplicateResponses(1, 1, 10);
    expect(result.total).toBe(0);
    expect(result.data).toEqual([]);
  });

  it('detects duplicates across physical units in different booklets of the same person', async () => {
    const personsRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          {
            id: 1, workspace_id: 1, consider: true, login: 'user1'
          }
        ])
    } as unknown as Repository<Persons>;
    const bookletRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          { id: 20, personid: 1, bookletinfo: { name: 'B1' } },
          { id: 21, personid: 1, bookletinfo: { name: 'B2' } }
        ])
    } as unknown as Repository<Booklet>;
    const unitRepo = {
      find: jest.fn().mockResolvedValue([
        { id: 10, name: 'U1', bookletid: 20 },
        { id: 11, name: 'U1', bookletid: 21 }
      ])
    } as unknown as Repository<Unit>;
    const responseRepo = {
      find: jest.fn().mockResolvedValue([
        {
          id: 100, unitid: 10, variableid: 'A1', value: 'x', status: 1
        },
        {
          id: 101, unitid: 11, variableid: 'A1', value: 'y', status: 2
        }
      ])
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepo,
      unitRepo,
      personsRepo,
      bookletRepo,
      {} as Repository<FileUpload>
    );
    const result = await service.validateDuplicateResponses(1, 1, 10);
    expect(result.total).toBe(1);
    expect(result.data[0].duplicates.length).toBe(2);
  });

  it('returns empty result when workspaceId is not provided', async () => {
    const service = new WorkspaceResponseValidationService(
      {} as Repository<ResponseEntity>,
      {} as Repository<Unit>,
      {} as Repository<Persons>,
      {} as Repository<Booklet>,
      {} as Repository<FileUpload>
    );
    const result = await service.validateDuplicateResponses(
      0 as unknown as number,
      1,
      10
    );
    expect(result.total).toBe(0);
  });
});

describe('WorkspaceResponseValidationService.validateResponseStatus', () => {
  const makeQueryBuilder = (units: Unit[]) => ({
    innerJoin: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue(units),
    getRawMany: jest.fn().mockResolvedValue(units.map(u => ({ unit_id: u.id })))
  });

  it('accepts valid response status', async () => {
    const personsRepo = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;
    const unitRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue(
          makeQueryBuilder([{ id: 10, name: 'U1' } as unknown as Unit])
        )
    } as unknown as Repository<Unit>;
    const responseRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          {
            id: 100,
            unitid: 10,
            variableid: 'A1',
            value: 'x',
            status: 1,
            unit: { id: 10, name: 'U1' }
          }
        ])
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepo,
      unitRepo,
      personsRepo,
      {} as Repository<Booklet>,
      {} as Repository<FileUpload>
    );
    const result = await service.validateResponseStatus(1, 1, 10);
    expect(result.total).toBe(0);
  });

  it('flags invalid response status', async () => {
    const personsRepo = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;
    const unitRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue(
          makeQueryBuilder([{ id: 10, name: 'U1' } as unknown as Unit])
        )
    } as unknown as Repository<Unit>;
    const responseRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          {
            id: 100,
            unitid: 10,
            variableid: 'A1',
            value: 'x',
            status: 999,
            unit: { id: 10, name: 'U1' }
          }
        ])
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepo,
      unitRepo,
      personsRepo,
      {} as Repository<Booklet>,
      {} as Repository<FileUpload>
    );
    const result = await service.validateResponseStatus(1, 1, 10);
    expect(result.total).toBe(1);
    expect(result.data[0].errorReason).toContain('Invalid response status');
  });

  it('returns empty result when workspaceId is not provided', async () => {
    const service = new WorkspaceResponseValidationService(
      {} as Repository<ResponseEntity>,
      {} as Repository<Unit>,
      {} as Repository<Persons>,
      {} as Repository<Booklet>,
      {} as Repository<FileUpload>
    );
    const result = await service.validateResponseStatus(
      0 as unknown as number,
      1,
      10
    );
    expect(result.total).toBe(0);
  });
});

const createMutationLockMock = () => {
  const queryRunner = {
    connect: jest.fn().mockResolvedValue(undefined),
    query: jest.fn().mockResolvedValue([]),
    release: jest.fn().mockResolvedValue(undefined)
  };
  const connection = {
    createQueryRunner: jest.fn(() => queryRunner)
  };

  return {
    connection,
    manager: { dataSource: connection },
    queryRunner
  };
};

describe('WorkspaceResponseValidationService.deleteInvalidResponses', () => {
  beforeEach(() => { jest.spyOn(JournalService, 'recordEventInTransaction').mockResolvedValue(undefined as never); });
  afterEach(() => { jest.restoreAllMocks(); });
  const makeQueryBuilder = (units: Unit[]) => ({
    innerJoin: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue(units),
    getRawMany: jest.fn().mockResolvedValue(units.map(u => ({ unit_id: u.id })))
  });

  it('deletes specified response IDs', async () => {
    const mutationLock = createMutationLockMock();
    const deleteMock = jest.fn().mockResolvedValue({ affected: 1 } as DeleteResult);
    const personsRepo = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;
    const unitRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue(
          makeQueryBuilder([{ id: 10, name: 'U1' } as unknown as Unit])
        )
    } as unknown as Repository<Unit>;
    const responseRepo = {
      delete: deleteMock,
      find: jest.fn().mockResolvedValue([{ id: 100, unitid: 10 }]),
      manager: mutationLock.manager
    } as unknown as Repository<ResponseEntity>;
    enableDeletionTransactions(responseRepo);

    const service = new WorkspaceResponseValidationService(
      responseRepo,
      unitRepo,
      personsRepo,
      {} as Repository<Booklet>,
      {} as Repository<FileUpload>
    );
    const result = await service.deleteInvalidResponses(1, [100], { actorUserId: 7, jobId: 'validation-1' });
    expect(result).toBe(1);
    expect(deleteMock).toHaveBeenCalled();
    expect(mutationLock.queryRunner.query).toHaveBeenNthCalledWith(
      1,
      'SELECT pg_advisory_lock($1::int, $2::int)',
      [774020251, 1]
    );
    expect(mutationLock.queryRunner.query).toHaveBeenNthCalledWith(
      2,
      'SELECT pg_advisory_unlock($1::int, $2::int)',
      [774020251, 1]
    );

    const lockOrder = mutationLock.queryRunner.query.mock.invocationCallOrder[0];
    const deleteOrder = deleteMock.mock.invocationCallOrder[0];
    const unlockOrder = mutationLock.queryRunner.query.mock.invocationCallOrder[1];

    expect(lockOrder).toBeLessThan(deleteOrder);
    expect(deleteOrder).toBeLessThan(unlockOrder);
    expect(JournalService.recordEventInTransaction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      actorUserId: 7,
      actorType: 'job',
      jobId: 'validation-1',
      workspaceId: 1,
      eventType: 'TEST_RESULT_RESPONSES_DELETED'
    }));
  });

  it('rejects the deletion transaction when its audit write fails and still releases the lock', async () => {
    const mutationLock = createMutationLockMock();
    const repository = {
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
      find: jest.fn().mockResolvedValue([{ id: 100, unitid: 10 }]),
      manager: mutationLock.manager
    } as unknown as Repository<ResponseEntity>;
    enableDeletionTransactions(repository);
    const service = new WorkspaceResponseValidationService(
      repository,
      { createQueryBuilder: jest.fn().mockReturnValue(makeQueryBuilder([{ id: 10 } as Unit])) } as never,
      { find: jest.fn().mockResolvedValue([{ id: 1 }]) } as never,
      {} as Repository<Booklet>,
      {} as Repository<FileUpload>
    );
    jest.mocked(JournalService.recordEventInTransaction).mockRejectedValueOnce(new Error('audit unavailable'));
    await expect(service.deleteInvalidResponses(1, [100], { actorUserId: 7 })).rejects.toThrow('audit unavailable');
    expect(repository.manager.transaction).toHaveBeenCalled();
    expect(mutationLock.queryRunner.release).toHaveBeenCalled();
    expect(mutationLock.queryRunner.query).toHaveBeenLastCalledWith('SELECT pg_advisory_unlock($1::int, $2::int)', [774020251, 1]);
  });

  it('returns 0 when no response IDs provided', async () => {
    const service = new WorkspaceResponseValidationService(
      {} as Repository<ResponseEntity>,
      {} as Repository<Unit>,
      {} as Repository<Persons>,
      {} as Repository<Booklet>,
      {} as Repository<FileUpload>
    );
    const result = await service.deleteInvalidResponses(1, []);
    expect(result).toBe(0);
  });

  it('returns 0 when workspaceId is not provided', async () => {
    const service = new WorkspaceResponseValidationService(
      {} as Repository<ResponseEntity>,
      {} as Repository<Unit>,
      {} as Repository<Persons>,
      {} as Repository<Booklet>,
      {} as Repository<FileUpload>
    );
    const result = await service.deleteInvalidResponses(
      0 as unknown as number,
      [100]
    );
    expect(result).toBe(0);
  });
});

describe('WorkspaceResponseValidationService.deleteAllInvalidResponses', () => {
  beforeEach(() => { jest.spyOn(JournalService, 'recordEventInTransaction').mockResolvedValue(undefined as never); });
  afterEach(() => { jest.restoreAllMocks(); });
  const makeUnitXml = (
    unitId: string,
    variables: Array<{ alias: string; type: string }>
  ): Buffer => {
    const vars = variables
      .map(v => `<Variable alias="${v.alias}" type="${v.type}"/>`)
      .join('');
    return Buffer.from(
      `<Unit><Metadata><Id>${unitId}</Id></Metadata><BaseVariables>${vars}</BaseVariables></Unit>`
    );
  };

  const makeQueryBuilder = (units: Unit[]) => ({
    innerJoin: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue(units),
    getRawMany: jest.fn().mockResolvedValue(units.map(u => ({ unit_id: u.id })))
  });

  it.each(['variables', 'variableTypes'] as const)('leaves conflicting definitions untouched when deleting %s', async check => {
    const responses = {
      find: jest.fn().mockResolvedValue([{
        id: 100, unitid: 10, variableid: 'A1', value: 'abc', status: 3
      }]),
      delete: jest.fn(),
      manager: createMutationLockMock().manager
    };
    const files = ['string', 'integer'].map(type => ({ data: makeUnitXml('U1', [{ alias: 'A1', type }]) }));
    const service = new WorkspaceResponseValidationService(
      responses as unknown as Repository<ResponseEntity>,
      { createQueryBuilder: jest.fn().mockReturnValue(makeQueryBuilder([{ id: 10, name: 'U1' } as Unit])) } as unknown as Repository<Unit>,
      { find: jest.fn().mockResolvedValue([{ id: 1 }]) } as unknown as Repository<Persons>,
      {} as Repository<Booklet>,
      { find: jest.fn().mockResolvedValue(files) } as unknown as Repository<FileUpload>
    );
    expect(await service.deleteAllInvalidResponses(1, check)).toBe(0);
    expect(responses.find).toHaveBeenCalled();
    expect(responses.delete).not.toHaveBeenCalled();
  });

  it('limits bulk type deletion to invalid responses matched by ID or alias', async () => {
    const data = Buffer.from(
      '<Unit><Metadata><Id>U1</Id></Metadata><BaseVariables><Variable id="V1" alias="A1" type="integer"/>' +
      '<Variable id="V2" type="no-value"/></BaseVariables><DerivedVariables><Variable id="D1" type="integer"/></DerivedVariables></Unit>'
    );
    const rows = ['V1', 'A1', 'V1', 'A1', 'X1', 'V2', 'D1'].map((variableid, index) => ({
      id: index + 1, unitid: 10, variableid, value: index === 2 || index === 3 ? '17' : 'abc', status: 3
    }));
    const responses = {
      find: jest.fn().mockResolvedValueOnce(rows).mockResolvedValueOnce(rows.slice(0, 2)),
      delete: jest.fn().mockResolvedValue({ affected: 2 }),
      manager: createMutationLockMock().manager
    } as unknown as Repository<ResponseEntity>;
    enableDeletionTransactions(responses);
    const service = new WorkspaceResponseValidationService(
      responses,
      { createQueryBuilder: jest.fn().mockReturnValue(makeQueryBuilder([{ id: 10, name: 'U1' } as Unit])) } as unknown as Repository<Unit>,
      { find: jest.fn().mockResolvedValue([{ id: 1 }]) } as unknown as Repository<Persons>,
      {} as Repository<Booklet>,
      { find: jest.fn().mockResolvedValue([{ data }]) } as unknown as Repository<FileUpload>
    );
    expect(await service.deleteAllInvalidResponses(1, 'variableTypes')).toBe(2);
    expect(responses.find).toHaveBeenLastCalledWith(expect.objectContaining({ where: { id: In([1, 2]) } }));
    expect(responses.delete).toHaveBeenCalledWith({ id: In([1, 2]), unitid: In([10]) });
  });

  it('deletes invalid variable responses', async () => {
    const mutationLock = createMutationLockMock();
    const filesRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          { data: makeUnitXml('U1', [{ alias: 'A1', type: 'string' }]) }
        ])
    } as unknown as Repository<FileUpload>;
    const personsRepo = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 1, workspace_id: 1, consider: true }])
    } as unknown as Repository<Persons>;
    const unitRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue(
          makeQueryBuilder([{ id: 10, name: 'U1' } as unknown as Unit])
        )
    } as unknown as Repository<Unit>;
    const responseRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          {
            id: 100,
            unitid: 10,
            variableid: 'UNKNOWN',
            value: 'x',
            unit: { id: 10, name: 'U1' }
          }
        ]),
      delete: jest.fn().mockResolvedValue({ affected: 1 } as DeleteResult),
      manager: mutationLock.manager
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepo,
      unitRepo,
      personsRepo,
      {} as Repository<Booklet>,
      filesRepo
    );
    enableDeletionTransactions(responseRepo);
    const result = await service.deleteAllInvalidResponses(1, 'variables');
    expect(result).toBe(1);
    expect(mutationLock.connection.createQueryRunner).toHaveBeenCalledTimes(1);
    expect(mutationLock.queryRunner.query).toHaveBeenCalledTimes(2);
  });

  it('deletes duplicate responses keeping best candidate', async () => {
    const mutationLock = createMutationLockMock();
    const personsRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          {
            id: 1, workspace_id: 1, consider: true, login: 'user1'
          }
        ])
    } as unknown as Repository<Persons>;
    const bookletRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          { id: 20, personid: 1, bookletinfo: { name: 'B1' } }
        ])
    } as unknown as Repository<Booklet>;
    const unitRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue(
          makeQueryBuilder([
            { id: 10, name: 'U1', bookletid: 20 } as unknown as Unit
          ])
        ),
      find: jest.fn().mockResolvedValue([{ id: 10, name: 'U1', bookletid: 20 }])
    } as unknown as Repository<Unit>;
    const responseRepo = {
      find: jest.fn().mockResolvedValue([
        {
          id: 100, unitid: 10, variableid: 'A1', value: 'x', status: 1
        },
        {
          id: 101, unitid: 10, variableid: 'A1', value: 'y', status: 1
        }
      ]),
      delete: jest.fn().mockResolvedValue({ affected: 1 } as DeleteResult),
      manager: mutationLock.manager
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepo,
      unitRepo,
      personsRepo,
      bookletRepo,
      {} as Repository<FileUpload>
    );
    enableDeletionTransactions(responseRepo);
    const result = await service.deleteAllInvalidResponses(
      1,
      'duplicateResponses'
    );
    expect(result).toBe(1);
  });

  it('prefers non-empty value, then newest response id', async () => {
    const mutationLock = createMutationLockMock();
    const personsRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          {
            id: 1, workspace_id: 1, consider: true, login: 'user1'
          }
        ])
    } as unknown as Repository<Persons>;
    const bookletRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          { id: 20, personid: 1, bookletinfo: { name: 'B1' } }
        ])
    } as unknown as Repository<Booklet>;
    const unitRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue(
          makeQueryBuilder([
            { id: 10, name: 'U1', bookletid: 20 } as unknown as Unit
          ])
        ),
      find: jest.fn().mockResolvedValue([{ id: 10, name: 'U1', bookletid: 20 }])
    } as unknown as Repository<Unit>;

    const duplicateRows = [
      {
        id: 100, unitid: 10, variableid: 'A1', value: '', status: 1
      },
      {
        id: 101, unitid: 10, variableid: 'A1', value: 'x', status: 2
      },
      {
        id: 102, unitid: 10, variableid: 'A1', value: 'x', status: 1
      }
    ];

    const deleteMock = jest.fn().mockResolvedValue({ affected: 2 } as DeleteResult);
    const responseRepo = {
      find: jest.fn().mockImplementation(({ where }) => {
        if (where?.id) {
          const findOperator = where.id as unknown as {
            value?: number[];
            [key: string]: unknown;
          };
          const idValues =
            findOperator.value ||
            (Reflect.get(findOperator, '_value') as number[] | undefined) ||
            [];
          return Promise.resolve(
            duplicateRows.filter(row => idValues.includes(row.id))
          );
        }
        return Promise.resolve(duplicateRows);
      }),
      delete: deleteMock,
      manager: mutationLock.manager
    } as unknown as Repository<ResponseEntity>;

    const service = new WorkspaceResponseValidationService(
      responseRepo,
      unitRepo,
      personsRepo,
      bookletRepo,
      {} as Repository<FileUpload>
    );
    enableDeletionTransactions(responseRepo);
    const result = await service.deleteAllInvalidResponses(
      1,
      'duplicateResponses'
    );

    expect(result).toBe(2);
    expect(deleteMock).toHaveBeenCalledWith({ id: In([100, 101]), unitid: In([10]) });
  });

  it('returns 0 when workspaceId is not provided', async () => {
    const service = new WorkspaceResponseValidationService(
      {} as Repository<ResponseEntity>,
      {} as Repository<Unit>,
      {} as Repository<Persons>,
      {} as Repository<Booklet>,
      {} as Repository<FileUpload>
    );
    const result = await service.deleteAllInvalidResponses(
      0 as unknown as number,
      'variables'
    );
    expect(result).toBe(0);
  });
});
