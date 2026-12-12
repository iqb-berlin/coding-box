import { Repository } from 'typeorm';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createCodingExportService } from './coding-export-test.factory';
import { ResponseEntity } from '../../entities/response.entity';
import { CodingJob } from '../../entities/coding-job.entity';
import { CodingJobVariable } from '../../entities/coding-job-variable.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { CoderTrainingDiscussionResult } from '../../entities/coder-training-discussion-result.entity';
import User from '../../entities/user.entity';
import { CodingListService } from './coding-list.service';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';

jest.mock('./coding-list.service', () => ({
  CodingListService: function MockCodingListService() {}
}));
jest.mock('../workspace/workspace-core.service', () => ({
  WorkspaceCoreService: function MockWorkspaceCoreService() {}
}));

type MockedRepo<T> = Partial<Record<keyof Repository<T>, jest.Mock>>;

function createServiceWithDetailedMocks(
  codingIssueOption: number,
  overrides: {
    unit?: Record<string, unknown>,
    units?: Record<string, unknown>[],
    discussionResults?: Record<string, unknown>[],
    users?: Record<string, unknown>[],
    totalCount?: number,
    notes?: string,
    missingsProfilesService?: { getMissingByIdForProfileOrDefault: jest.Mock }
  } = {}
) {
  const defaultUnit = {
    code: 7,
    coding_issue_option: codingIssueOption,
    notes: overrides.notes ?? '',
    updated_at: new Date('2026-04-14T10:00:00.000Z'),
    response_id: 123,
    unit_name: 'U1',
    variable_id: 'V1',
    coding_job: {
      training_id: null,
      codingJobCoders: [{ user: { username: 'coder1' } }]
    },
    response: {
      status_v1: 8,
      unit: {
        name: 'U1',
        booklet: {
          person: {
            login: 'p-login',
            code: 'p-code',
            group: 'G1'
          },
          bookletinfo: {
            name: 'B1'
          }
        }
      }
    }
  };

  const toDetailedRawRow = (unit: Record<string, unknown>) => {
    const codingJob = unit.coding_job as {
      training_id?: number | null;
      missings_profile_id?: number | null;
      codingJobCoders?: Array<{ user?: { username?: string } }>;
    } | undefined;
    const response = unit.response as {
      status_v1?: number | null;
      value?: string | null;
      unit?: {
        name?: string;
        booklet?: {
          person?: {
            login?: string;
            code?: string;
            group?: string;
          };
          bookletinfo?: {
            name?: string;
          };
        };
      };
    } | undefined;
    return {
      id: unit.id ?? 1,
      createdAt: unit.created_at ?? new Date('2026-04-14T09:00:00.000Z'),
      trainingId: codingJob?.training_id ?? null,
      missingsProfileId: codingJob?.missings_profile_id ?? null,
      responseId: unit.response_id ?? null,
      unitName: unit.unit_name ?? null,
      responseUnitName: response?.unit?.name ?? null,
      variableId: unit.variable_id ?? '',
      code: unit.code ?? null,
      notes: unit.notes ?? null,
      codingIssueOption: unit.coding_issue_option ?? null,
      updatedAt: unit.updated_at ?? null,
      coderName: unit.coderName ?? unit.coder_name ?? codingJob?.codingJobCoders?.[0]?.user?.username ?? null,
      statusV1: response?.status_v1 ?? null,
      bookletName: response?.unit?.booklet?.bookletinfo?.name ?? null,
      personLogin: response?.unit?.booklet?.person?.login ?? null,
      personCode: response?.unit?.booklet?.person?.code ?? null,
      personGroup: response?.unit?.booklet?.person?.group ?? null,
      responseValue: response?.value ?? null
    };
  };

  const rawRows = (overrides.units || [overrides.unit || defaultUnit]).map(toDetailedRawRow);
  const unitIdRows = Array.from(
    new Map(rawRows.map(row => [String(row.id), row])).values()
  );
  let idOffsetValue = 0;
  let idLimitValue = unitIdRows.length;
  let currentBatchIds: number[] = [];

  const totalCountQueryBuilder = {
    innerJoin: jest.fn().mockReturnThis(),
    leftJoin: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getCount: jest.fn().mockResolvedValue(overrides.totalCount ?? unitIdRows.length)
  };

  const unitIdsBatchQueryBuilder = {
    innerJoin: jest.fn().mockReturnThis(),
    innerJoinAndSelect: jest.fn().mockReturnThis(),
    leftJoin: jest.fn().mockReturnThis(),
    leftJoinAndSelect: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    addSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    offset: jest.fn((value: number) => {
      idOffsetValue = value;
      return unitIdsBatchQueryBuilder;
    }),
    limit: jest.fn((value: number) => {
      idLimitValue = value;
      return unitIdsBatchQueryBuilder;
    }),
    getRawMany: jest.fn().mockImplementation(() => Promise.resolve(
      unitIdRows
        .slice(idOffsetValue, idOffsetValue + idLimitValue)
        .map(row => ({ id: row.id }))
    ))
  };

  const captureBatchIds = (
    _condition: string,
    params?: { batchIds?: number[] }
  ) => {
    if (params?.batchIds) {
      currentBatchIds = params.batchIds;
    }
    return unitsBatchQueryBuilder;
  };

  const unitsBatchQueryBuilder = {
    innerJoin: jest.fn().mockReturnThis(),
    innerJoinAndSelect: jest.fn().mockReturnThis(),
    leftJoin: jest.fn().mockReturnThis(),
    leftJoinAndSelect: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    addSelect: jest.fn().mockReturnThis(),
    where: jest.fn(captureBatchIds),
    andWhere: jest.fn(captureBatchIds),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    offset: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue(overrides.units || [overrides.unit || defaultUnit]),
    getRawMany: jest.fn().mockImplementation(() => Promise.resolve(
      currentBatchIds.length > 0 ?
        rawRows.filter(row => currentBatchIds.includes(Number(row.id))) :
        rawRows
    ))
  };

  let codingJobUnitQueryBuilderCalls = 0;
  const codingJobUnitRepository: MockedRepo<CodingJobUnit> = {
    createQueryBuilder: jest.fn(() => {
      codingJobUnitQueryBuilderCalls += 1;
      if (codingJobUnitQueryBuilderCalls === 1) return totalCountQueryBuilder;
      return codingJobUnitQueryBuilderCalls % 2 === 0 ?
        unitIdsBatchQueryBuilder :
        unitsBatchQueryBuilder;
    })
  };

  const workspaceExclusionService = {
    resolveExclusionsForQueries: jest.fn().mockResolvedValue({
      globalIgnoredUnits: [],
      ignoredBooklets: [],
      testletIgnoredUnits: []
    })
  } as unknown as WorkspaceExclusionService;

  const discussionResultRepository = {
    find: jest.fn().mockResolvedValue(overrides.discussionResults || [])
  };
  const userRepository = {
    findBy: jest.fn().mockResolvedValue(overrides.users || [])
  };

  const service = createCodingExportService({} as Repository<ResponseEntity>,
    {} as Repository<CodingJob>,
    {} as Repository<CodingJobVariable>,
    codingJobUnitRepository as unknown as Repository<CodingJobUnit>,
    discussionResultRepository as unknown as Repository<CoderTrainingDiscussionResult>,
    userRepository as unknown as Repository<User>,
    {} as CodingListService,
    workspaceExclusionService,
    overrides.missingsProfilesService as never
  );

  return {
    service,
    totalCountQueryBuilder,
    unitIdsBatchQueryBuilder,
    unitsBatchQueryBuilder
  };
}

describe('Detailed coding export', () => {
  it('keeps comment and code value and writes code hint when coding_issue_option is set', async () => {
    const { service, totalCountQueryBuilder, unitsBatchQueryBuilder } = createServiceWithDetailedMocks(
      1,
      { notes: 'Coder comment' }
    );

    const buffer = await service.exportCodingResultsDetailed({ workspaceId: 1 });
    const csv = buffer.toString('utf-8');
    const rowFields = csv.trim().split('\n')[1].split(';');

    expect(csv).toContain('"Code";"Code-Hinweis"');
    expect(csv).toContain('"7";"Code-Vergabe unsicher"');
    expect(rowFields[6]).toBe('"Coder comment"');
    expect(rowFields[9]).toBe('"Code-Vergabe unsicher"');
    expect(totalCountQueryBuilder.leftJoin).toHaveBeenCalledWith('cju.response', 'countResp');
    expect(totalCountQueryBuilder.andWhere).toHaveBeenCalledWith(
      '(countResp.status_v1 IS NULL OR countResp.status_v1 NOT IN (:...excludedStatuses))',
      { excludedStatuses: [0, 1, 2, 10] }
    );
    expect(unitsBatchQueryBuilder.andWhere).toHaveBeenCalledWith(
      '(resp.status_v1 IS NULL OR resp.status_v1 NOT IN (:...excludedStatuses))',
      { excludedStatuses: [0, 1, 2, 10] }
    );
  });

  it('adds response values to detailed exports only when requested', async () => {
    const { service, unitsBatchQueryBuilder } = createServiceWithDetailedMocks(1, {
      unit: {
        code: 7,
        coding_issue_option: 1,
        notes: 'Coder comment',
        updated_at: new Date('2026-04-14T10:00:00.000Z'),
        response_id: 123,
        unit_name: 'U1',
        variable_id: 'V1',
        coding_job: {
          training_id: null,
          codingJobCoders: [{ user: { username: 'coder1' } }]
        },
        response: {
          status_v1: 8,
          value: '{"answer":"A"}',
          unit: {
            name: 'U1',
            booklet: {
              person: {
                login: 'p-login',
                code: 'p-code',
                group: 'G1'
              },
              bookletinfo: {
                name: 'B1'
              }
            }
          }
        }
      }
    });

    const buffer = await service.exportCodingResultsDetailed({ workspaceId: 1, includeResponseValues: true });
    const [header, row] = buffer.toString('utf-8').trim().split('\n');

    expect(header).toContain('"Variable";"value";"Kommentar"');
    expect(row).toContain('"V1";"{""answer"":""A""}";"Coder comment"');
    expect(unitsBatchQueryBuilder.addSelect).toHaveBeenCalledWith('resp.value', 'responseValue');
  });

  it('paginates detailed raw export batches without repeating rows', async () => {
    const units = Array.from({ length: 501 }, (_, index) => ({
      id: index + 1,
      code: index % 10,
      coding_issue_option: 0,
      notes: '',
      updated_at: new Date('2026-04-14T10:00:00.000Z'),
      response_id: 1000 + index,
      unit_name: 'U1',
      variable_id: `V${index + 1}`,
      coding_job: {
        training_id: null,
        codingJobCoders: [{ user: { username: 'coder1' } }]
      },
      response: {
        status_v1: 8,
        unit: {
          name: 'U1',
          booklet: {
            person: {
              login: `p-login-${index + 1}`,
              code: `p-code-${index + 1}`,
              group: 'G1'
            },
            bookletinfo: {
              name: 'B1'
            }
          }
        }
      }
    }));
    const { service, unitIdsBatchQueryBuilder, unitsBatchQueryBuilder } = createServiceWithDetailedMocks(0, {
      units,
      totalCount: units.length
    });

    const buffer = await service.exportCodingResultsDetailed({ workspaceId: 1 });
    const dataRows = buffer.toString('utf-8').trimEnd().split('\n').slice(1);

    expect(dataRows).toHaveLength(501);
    expect(new Set(dataRows).size).toBe(501);
    expect(unitsBatchQueryBuilder.getRawMany).toHaveBeenCalledTimes(2);
    expect(unitIdsBatchQueryBuilder.getRawMany).toHaveBeenCalledTimes(2);
    expect(unitIdsBatchQueryBuilder.offset).toHaveBeenNthCalledWith(1, 0);
    expect(unitIdsBatchQueryBuilder.offset).toHaveBeenNthCalledWith(2, 500);
    expect(unitIdsBatchQueryBuilder.limit).toHaveBeenCalledWith(500);
    expect(unitsBatchQueryBuilder.offset).not.toHaveBeenCalled();
    expect(unitsBatchQueryBuilder.limit).not.toHaveBeenCalled();
    expect(unitsBatchQueryBuilder.skip).not.toHaveBeenCalled();
    expect(unitsBatchQueryBuilder.take).not.toHaveBeenCalled();
  });

  it('exports all detailed rows when coding-unit batches fan out through assigned coders', async () => {
    const units = Array.from({ length: 300 }, (_, index) => [
      'coder-a',
      'coder-b'
    ].map(coderName => ({
      id: index + 1,
      coderName,
      code: index % 10,
      coding_issue_option: 0,
      notes: '',
      updated_at: new Date('2026-04-14T10:00:00.000Z'),
      response_id: 2000 + index,
      unit_name: 'U1',
      variable_id: `V${index + 1}`,
      coding_job: {
        training_id: null,
        codingJobCoders: [{ user: { username: coderName } }]
      },
      response: {
        status_v1: 8,
        unit: {
          name: 'U1',
          booklet: {
            person: {
              login: `p-login-${index + 1}`,
              code: `p-code-${index + 1}`,
              group: 'G1'
            },
            bookletinfo: {
              name: 'B1'
            }
          }
        }
      }
    }))).flat();
    const { service, unitIdsBatchQueryBuilder, unitsBatchQueryBuilder } = createServiceWithDetailedMocks(0, {
      units,
      totalCount: 300
    });

    const buffer = await service.exportCodingResultsDetailed({ workspaceId: 1 });
    const dataRows = buffer.toString('utf-8').trimEnd().split('\n').slice(1);

    expect(dataRows).toHaveLength(600);
    expect(new Set(dataRows).size).toBe(600);
    expect(dataRows.filter(row => row.includes('"coder-a"'))).toHaveLength(300);
    expect(dataRows.filter(row => row.includes('"coder-b"'))).toHaveLength(300);
    expect(unitIdsBatchQueryBuilder.getRawMany).toHaveBeenCalledTimes(1);
    expect(unitsBatchQueryBuilder.getRawMany).toHaveBeenCalledTimes(1);
  });

  it('emits one training manager row when a case spans detailed export batches', async () => {
    const units = Array.from({ length: 501 }, (_, index) => ({
      id: index + 1,
      code: 7,
      coding_issue_option: 0,
      notes: '',
      updated_at: new Date('2026-04-14T10:00:00.000Z'),
      response_id: 123,
      unit_name: 'U1',
      variable_id: `V${index + 1}`,
      coding_job: {
        training_id: 5,
        codingJobCoders: [{ user: { username: 'coder1' } }]
      },
      response: {
        status_v1: 8,
        unit: {
          name: 'U1',
          booklet: {
            person: {
              login: 'p-login',
              code: 'p-code',
              group: 'G1'
            },
            bookletinfo: {
              name: 'B1'
            }
          }
        }
      }
    }));
    const { service, unitIdsBatchQueryBuilder } = createServiceWithDetailedMocks(0, {
      units,
      totalCount: units.length,
      discussionResults: [{
        training_id: 5,
        response_id: 123,
        code: 4,
        score: 2,
        notes: 'Manager note',
        manager_user_id: 2,
        manager_name: 'stored-manager',
        updated_at: new Date('2026-04-14T11:00:00.000Z')
      }],
      users: [{ id: 2, username: 'manager1' }]
    });

    const buffer = await service.exportCodingResultsDetailed({ workspaceId: 1, coderTrainingIds: [5] });
    const dataRows = buffer.toString('utf-8').trimEnd().split('\n').slice(1);

    expect(dataRows).toHaveLength(502);
    expect(dataRows.filter(row => row.includes('"coder1"'))).toHaveLength(501);
    expect(dataRows.filter(row => row.includes('"manager1"'))).toHaveLength(1);
    expect(unitIdsBatchQueryBuilder.offset).toHaveBeenNthCalledWith(1, 0);
    expect(unitIdsBatchQueryBuilder.offset).toHaveBeenNthCalledWith(2, 500);
  });

  it('does not resolve manual missing profiles for regular detailed export codes', async () => {
    const missingsProfilesService = {
      getMissingByIdForProfileOrDefault: jest.fn().mockRejectedValue(new Error('unexpected missing lookup'))
    };
    const { service } = createServiceWithDetailedMocks(1, {
      missingsProfilesService,
      unit: {
        code: 7,
        score: 2,
        coding_issue_option: 1,
        notes: '',
        updated_at: new Date('2026-04-14T10:00:00.000Z'),
        response_id: 123,
        unit_name: 'U1',
        variable_id: 'V1',
        coding_job: {
          training_id: null,
          missings_profile_id: 77,
          codingJobCoders: [{ user: { username: 'coder1' } }]
        },
        response: {
          status_v1: 8,
          unit: {
            name: 'U1',
            booklet: {
              person: {
                login: 'p-login',
                code: 'p-code',
                group: 'G1'
              },
              bookletinfo: {
                name: 'B1'
              }
            }
          }
        }
      }
    });

    const buffer = await service.exportCodingResultsDetailed({ workspaceId: 1 });
    const csv = buffer.toString('utf-8');

    expect(csv).toContain('"7";"Code-Vergabe unsicher"');
    expect(missingsProfilesService.getMissingByIdForProfileOrDefault).not.toHaveBeenCalled();
  });

  it('skips detailed coding rows with excluded response statuses defensively', async () => {
    const { service } = createServiceWithDetailedMocks(1, {
      unit: {
        code: 7,
        coding_issue_option: 1,
        notes: '',
        updated_at: new Date('2026-04-14T10:00:00.000Z'),
        response_id: 123,
        unit_name: 'U1',
        variable_id: 'V1',
        coding_job: {
          training_id: null,
          codingJobCoders: [{ user: { username: 'coder1' } }]
        },
        response: {
          status_v1: 2,
          unit: {
            name: 'U1',
            booklet: {
              person: {
                login: 'p-login',
                code: 'p-code',
                group: 'G1'
              },
              bookletinfo: {
                name: 'B1'
              }
            }
          }
        }
      }
    });

    const buffer = await service.exportCodingResultsDetailed({ workspaceId: 1 });
    const csv = buffer.toString('utf-8');

    expect(csv).toContain('"Person Login";"Person Code";"Person Group"');
    expect(csv).not.toContain('"p-login"');
  });

  it('normalizes negative coding_issue_option values in detailed export', async () => {
    const { service } = createServiceWithDetailedMocks(-1);

    const buffer = await service.exportCodingResultsDetailed({ workspaceId: 1 });
    const csv = buffer.toString('utf-8');

    expect(csv).toContain('"7";"Code-Vergabe unsicher"');
  });

  it('emits detailed discussion rows even when the coder unit has no code', async () => {
    const { service } = createServiceWithDetailedMocks(0, {
      unit: {
        code: null,
        coding_issue_option: null,
        notes: '',
        updated_at: new Date('2026-04-14T10:00:00.000Z'),
        response_id: 123,
        unit_name: 'U1',
        variable_id: 'V1',
        coding_job: {
          training_id: 5,
          codingJobCoders: [{ user: { username: 'coder1' } }]
        },
        response: {
          unit: {
            name: 'U1',
            booklet: {
              person: {
                login: 'p-login',
                code: 'p-code',
                group: 'G1'
              },
              bookletinfo: {
                name: 'B1'
              }
            }
          }
        }
      },
      discussionResults: [{
        training_id: 5,
        response_id: 123,
        code: 4,
        score: 2,
        notes: 'Replay note',
        manager_user_id: 2,
        manager_name: 'stored-manager',
        updated_at: new Date('2026-04-14T11:00:00.000Z')
      }],
      users: [{ id: 2, username: 'manager1' }]
    });

    const buffer = await service.exportCodingResultsDetailed({ workspaceId: 1, coderTrainingIds: [5] });
    const csv = buffer.toString('utf-8');

    expect(csv).not.toContain('"coder1";"U1";"V1"');
    const managerRow = csv.split('\n').find(row => row.includes('"manager1";"U1";"V1"'));
    expect(managerRow?.split(';')).toEqual([
      '"p-login"',
      '"p-code"',
      '"G1"',
      '"manager1"',
      '"U1"',
      '"V1"',
      '"Replay note"',
      expect.any(String),
      '"4"',
      '""'
    ]);
  });

  it('leaves training discussion results empty when no manager result was stored', async () => {
    const { service } = createServiceWithDetailedMocks(0, {
      unit: {
        code: 7,
        coding_issue_option: null,
        notes: '',
        updated_at: new Date('2026-04-14T10:00:00.000Z'),
        response_id: 123,
        unit_name: 'U1',
        variable_id: 'V1',
        coding_job: {
          training_id: 5,
          codingJobCoders: [{ user: { username: 'coder1' } }]
        },
        response: {
          status_v1: 8,
          unit: {
            name: 'U1',
            booklet: {
              person: {
                login: 'p-login',
                code: 'p-code',
                group: 'G1'
              },
              bookletinfo: {
                name: 'B1'
              }
            }
          }
        }
      },
      discussionResults: [],
      users: []
    });

    const buffer = await service.exportCodingResultsDetailed({ workspaceId: 1, coderTrainingIds: [5] });
    const csv = buffer.toString('utf-8');
    const rows = csv.trim().split('\n');

    expect(rows).toHaveLength(2);
    expect(csv).toContain('"p-login";"p-code";"G1";"coder1";"U1";"V1";"";');
    expect(csv).not.toContain('"manager1"');
    expect(csv).not.toContain('"stored-manager"');
  });

  it('rejects detailed export when scoped filters match no coding rows', async () => {
    const { service } = createServiceWithDetailedMocks(0, { totalCount: 0 });

    await expect(service.exportCodingResultsDetailed({ workspaceId: 1, jobDefinitionIds: [123] })).rejects.toThrow('Keine Kodierergebnisse für den gewählten Job-/Training-/Kodierer-Filter');
  });

  it('checks cancellation throughout detailed coding result batches', async () => {
    const { service, unitsBatchQueryBuilder } = createServiceWithDetailedMocks(1);
    const checkCancellation = jest.fn().mockResolvedValue(undefined);

    await service.exportCodingResultsDetailed({ workspaceId: 1, checkCancellation });

    expect(unitsBatchQueryBuilder.getRawMany).toHaveBeenCalled();
    expect(checkCancellation.mock.calls.length).toBeGreaterThan(3);
  });

  describe('detailed CSV file security', () => {
    let directory: string;
    let filePath: string;

    beforeEach(() => {
      directory = fs.mkdtempSync(path.join(os.tmpdir(), 'detailed-export-'));
      filePath = path.join(directory, 'export.csv');
    });

    afterEach(() => {
      jest.restoreAllMocks();
      fs.rmSync(directory, { recursive: true, force: true });
    });

    const exportToFile = (
      service: ReturnType<typeof createServiceWithDetailedMocks>['service'],
      destination: string,
      checkCancellation?: () => Promise<void>,
      coderTrainingIds?: number[]
    ) => service.exportCodingResultsDetailedToFile(destination, { workspaceId: 1, checkCancellation, coderTrainingIds });

    it('writes the same optional columns to file and download even without a replay host', async () => {
      const options = { workspaceId: 1, includeResponseValues: true, includeReplayUrl: true };
      const download = await createServiceWithDetailedMocks(1).service.exportCodingResultsDetailed(options);
      await createServiceWithDetailedMocks(1).service.exportCodingResultsDetailedToFile(filePath, options);
      expect(fs.readFileSync(filePath)).toEqual(download);
      const [header, row] = download.toString('utf8').trimEnd().split('\n');
      expect(header).toContain('"value"');
      expect(header).toContain('"Replay URL"');
      expect(row.split(';')).toHaveLength(header.split(';').length);
    });

    it('keeps the CSV private after it leaves the working directory', async () => {
      const { service } = createServiceWithDetailedMocks(1);
      const expected = await createServiceWithDetailedMocks(1).service.exportCodingResultsDetailed({ workspaceId: 1 });

      await exportToFile(service, filePath);
      const publishedPath = path.join(directory, 'published.csv');
      fs.renameSync(filePath, publishedPath);

      const publishedFile = await fs.promises.open(publishedPath, 'r');
      try {
        expect((await publishedFile.stat()).mode % 0o1000).toBe(0o600);
        expect(await publishedFile.readFile()).toEqual(expected);
      } finally {
        await publishedFile.close();
      }
    });

    it('rejects an existing file without overwriting its contents', async () => {
      const { service } = createServiceWithDetailedMocks(1);
      fs.writeFileSync(filePath, 'existing data');

      await expect(exportToFile(service, filePath)).rejects.toThrow('EEXIST');
      expect(fs.readFileSync(filePath, 'utf8')).toBe('existing data');
    });

    it('rejects a preexisting symlink without modifying its target', async () => {
      const { service } = createServiceWithDetailedMocks(1);
      const target = path.join(directory, 'target.csv');
      fs.writeFileSync(target, 'unrelated data');
      fs.symlinkSync(target, filePath);

      await expect(exportToFile(service, filePath)).rejects.toThrow('EEXIST');
      expect(fs.readFileSync(target, 'utf8')).toBe('unrelated data');
    });

    it('does not redirect later batches when the pathname is replaced by a symlink', async () => {
      const { service } = createServiceWithDetailedMocks(1);
      const expected = await createServiceWithDetailedMocks(1).service.exportCodingResultsDetailed({ workspaceId: 1 });
      const originalPath = path.join(directory, 'original.csv');
      const target = path.join(directory, 'target.csv');
      fs.writeFileSync(target, 'unrelated data');
      let replaced = false;
      const replacePath = async () => {
        if (!replaced && fs.existsSync(filePath)) {
          fs.renameSync(filePath, originalPath);
          fs.symlinkSync(target, filePath);
          replaced = true;
        }
      };

      await exportToFile(service, filePath, replacePath);

      expect(replaced).toBe(true);
      expect(fs.readFileSync(target, 'utf8')).toBe('unrelated data');
      expect(fs.readFileSync(originalPath)).toEqual(expected);
    });

    it('preserves every batch and the trailing training discussion row', async () => {
      const overrides = {
        units: Array.from({ length: 501 }, (_, index) => ({
          id: index + 1,
          code: 7,
          response_id: index + 1,
          unit_name: 'UNIT',
          variable_id: `VAR${index}`,
          notes: 'A "quoted" comment; with\nline break',
          coding_job: {
            training_id: 5,
            codingJobCoders: [{ user: { username: 'coder1' } }]
          }
        })),
        discussionResults: [{
          training_id: 5,
          response_id: 501,
          code: 4,
          notes: 'Final discussion',
          manager_user_id: 2,
          updated_at: new Date('2026-04-14T11:00:00.000Z')
        }],
        users: [{ id: 2, username: 'manager1' }]
      };
      const { service } = createServiceWithDetailedMocks(0, overrides);
      const expected = await createServiceWithDetailedMocks(0, overrides).service.exportCodingResultsDetailed({ workspaceId: 1, coderTrainingIds: [5] });

      await exportToFile(service, filePath, undefined, [5]);

      expect(fs.readFileSync(filePath)).toEqual(expected);
      expect(expected.toString('utf8').trimEnd().split('\n').pop())
        .toContain('"manager1";"UNIT";"VAR500";"Final discussion"');
    });

    it.each(['success', 'cancellation', 'query failure', 'write failure'])(
      'closes its file handle after %s', async outcome => {
        const { service, unitsBatchQueryBuilder } = createServiceWithDetailedMocks(1);
        const open = fs.promises.open.bind(fs.promises);
        let handle: Awaited<ReturnType<typeof open>> | undefined;
        jest.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
          handle = await open(...args);
          if (outcome === 'write failure') {
            jest.spyOn(handle, 'writeFile').mockRejectedValue(new Error('Disk full'));
          }
          return handle;
        });
        const cancellation = new Error('Export job file-test was cancelled');
        const checkCancellation = async () => {
          if (outcome === 'cancellation' && fs.existsSync(filePath)) {
            throw cancellation;
          }
        };
        if (outcome === 'query failure') {
          unitsBatchQueryBuilder.getRawMany.mockRejectedValue(new Error('Query failed'));
        }

        const result = exportToFile(service, filePath, checkCancellation);
        if (outcome === 'success') await result;
        else if (outcome === 'cancellation') await expect(result).rejects.toBe(cancellation);
        else await expect(result).rejects.toThrow(outcome === 'query failure' ? 'Query failed' : 'Disk full');

        expect(handle).toBeDefined();
        await expect(handle?.stat()).rejects.toMatchObject({ code: 'EBADF' });
      }
    );
  });
});
