import { createJobFixture } from './coding-job-service-test.factory';

describe('CodingJobService loading progress and review results', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it('maps saved coding progress and notes by composite key', async () => {
    const {
      service, codingJobRepository, codingJobUnitRepository, fileUploadRepository
    } = createJobFixture();
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3 });
    codingJobUnitRepository.find.mockResolvedValueOnce([
      {
        person_login: 'login',
        person_code: 'code',
        booklet_name: 'booklet',
        unit_name: 'UNIT',
        variable_id: 'VAR',
        unit_alias: 'ALIAS',
        is_open: false,
        code: 1,
        score: 4,
        coding_issue_option: -2
      },
      {
        person_login: 'login',
        person_code: 'code',
        person_group: 'group',
        booklet_name: 'booklet',
        unit_name: 'UNIT',
        variable_id: 'GROUPED',
        unit_alias: null,
        is_open: false,
        code: 2,
        score: 1,
        coding_issue_option: null
      },
      {
        person_login: 'login',
        person_code: 'code',
        booklet_name: 'booklet',
        unit_name: 'UNIT',
        variable_id: 'OPEN',
        unit_alias: null,
        is_open: true,
        code: null,
        score: null,
        coding_issue_option: null
      }
    ]);
    fileUploadRepository.find
      .mockResolvedValueOnce([
        {
          file_id: 'ALIAS',
          data: '<Unit><CodingSchemeRef>SCHEME</CodingSchemeRef></Unit>'
        }
      ])
      .mockResolvedValueOnce([
        {
          file_id: 'SCHEME',
          data: {
            variableCodings: [
              { id: 'VAR', codes: [{ id: 1, code: 'A', label: 'Alpha' }] }
            ]
          }
        }
      ]);

    const progress = await service.getCodingProgress(1);

    expect(progress['login@code@booklet::booklet::UNIT::VAR']).toEqual({
      id: 1,
      code: 'A',
      label: 'Alpha',
      score: 4,
      codingIssueOption: -2
    });
    expect(progress['login@code@booklet::booklet::UNIT::OPEN:open']).toEqual({
      id: -1,
      code: '',
      label: 'OPEN'
    });
    expect(
      progress['login@code@group@booklet::booklet::UNIT::GROUPED']
    ).toEqual({
      id: 2,
      code: undefined,
      label: undefined,
      score: 1
    });

    codingJobUnitRepository.find.mockResolvedValueOnce([
      {
        person_login: 'login',
        person_code: 'code',
        person_group: 'group',
        booklet_name: 'booklet',
        unit_name: 'UNIT',
        variable_id: 'VAR',
        notes: 'remember'
      }
    ]);

    await expect(service.getCodingNotes(1)).resolves.toEqual({
      'login@code@group@booklet::booklet::UNIT::VAR': 'remember'
    });
  });

  it('overlays resolved coding issue review progress on the source coding job', async () => {
    const {
      service, codingJobRepository, codingJobUnitRepository, mockCodingScheme
    } = createJobFixture();
    codingJobRepository.findOne.mockResolvedValueOnce({
      id: 1,
      workspace_id: 3,
      job_type: 'regular'
    }).mockResolvedValueOnce({
      id: 1,
      workspace_id: 3,
      job_type: 'regular'
    });
    codingJobUnitRepository.find
      .mockResolvedValueOnce([
        {
          coding_job_id: 1,
          workspace_id: 3,
          response_id: 99,
          person_login: 'login',
          person_code: 'code',
          person_group: '',
          booklet_name: 'booklet',
          unit_name: 'UNIT',
          unit_alias: 'ALIAS',
          variable_id: 'VAR',
          variable_anchor: 'VAR',
          is_open: false,
          code: -2,
          score: null,
          coding_issue_option: -2
        }
      ])
      .mockResolvedValueOnce([
        {
          coding_job_id: 77,
          workspace_id: 3,
          response_id: 99,
          person_login: 'login',
          person_code: 'code',
          person_group: '',
          booklet_name: 'booklet',
          unit_name: 'UNIT',
          unit_alias: 'ALIAS',
          variable_id: 'VAR',
          variable_anchor: 'VAR',
          is_open: false,
          code: 7,
          score: 2,
          coding_issue_option: null
        }
      ]);
    codingJobRepository.find.mockResolvedValueOnce([
      {
        id: 77,
        workspace_id: 3,
        job_type: 'coding_issue_review',
        source_coding_job_id: 1,
        codingJobCoders: [{ user_id: 42 }]
      }
    ]);
    mockCodingScheme({ codeId: 7, score: 2 });

    await expect(service.getCodingProgress(1)).resolves.toEqual({
      'login@code@booklet::booklet::UNIT::VAR': {
        id: 7,
        code: '7',
        label: 'Code 7',
        score: 2
      }
    });
  });

  it('uses the latest coding issue review progress when multiple managers reviewed the same unit', async () => {
    const {
      service, codingJobRepository, codingJobUnitRepository, mockCodingScheme
    } = createJobFixture();
    codingJobRepository.findOne.mockResolvedValueOnce({
      id: 1,
      workspace_id: 3,
      job_type: 'regular'
    }).mockResolvedValueOnce({
      id: 1,
      workspace_id: 3,
      job_type: 'regular'
    });
    codingJobUnitRepository.find
      .mockResolvedValueOnce([
        {
          coding_job_id: 1,
          workspace_id: 3,
          response_id: 99,
          person_login: 'login',
          person_code: 'code',
          person_group: '',
          booklet_name: 'booklet',
          unit_name: 'UNIT',
          unit_alias: 'ALIAS',
          variable_id: 'VAR',
          variable_anchor: 'VAR',
          is_open: false,
          code: -2,
          score: null,
          coding_issue_option: -2
        }
      ])
      .mockResolvedValueOnce([
        {
          id: 101,
          coding_job_id: 77,
          workspace_id: 3,
          response_id: 99,
          person_login: 'login',
          person_code: 'code',
          person_group: '',
          booklet_name: 'booklet',
          unit_name: 'UNIT',
          unit_alias: 'ALIAS',
          variable_id: 'VAR',
          variable_anchor: 'VAR',
          is_open: false,
          code: 7,
          score: 2,
          coding_issue_option: null,
          updated_at: new Date('2026-01-01T00:00:00Z')
        },
        {
          id: 102,
          coding_job_id: 78,
          workspace_id: 3,
          response_id: 99,
          person_login: 'login',
          person_code: 'code',
          person_group: '',
          booklet_name: 'booklet',
          unit_name: 'UNIT',
          unit_alias: 'ALIAS',
          variable_id: 'VAR',
          variable_anchor: 'VAR',
          is_open: false,
          code: 9,
          score: 3,
          coding_issue_option: null,
          updated_at: new Date('2026-01-02T00:00:00Z')
        }
      ]);
    codingJobRepository.find.mockResolvedValueOnce([
      {
        id: 77,
        workspace_id: 3,
        job_type: 'coding_issue_review',
        source_coding_job_id: 1,
        codingJobCoders: [{ user_id: 42 }]
      },
      {
        id: 78,
        workspace_id: 3,
        job_type: 'coding_issue_review',
        source_coding_job_id: 1,
        codingJobCoders: [{ user_id: 43 }]
      }
    ]);
    mockCodingScheme({ codeId: 9, score: 3 });

    await expect(service.getCodingProgress(1)).resolves.toEqual({
      'login@code@booklet::booklet::UNIT::VAR': {
        id: 9,
        code: '9',
        label: 'Code 9',
        score: 3
      }
    });
    expect(codingJobUnitRepository.find).toHaveBeenLastCalledWith(
      expect.objectContaining({
        order: {
          updated_at: 'ASC',
          id: 'ASC'
        }
      })
    );
  });

  it('ignores older open coding issue review units when the latest review unit resolves the issue', async () => {
    const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
    const arrangeReviewUnits = () => {
      codingJobRepository.findOne.mockResolvedValueOnce({
        id: 1,
        workspace_id: 3,
        job_type: 'regular'
      }).mockResolvedValueOnce({
        id: 1,
        workspace_id: 3,
        job_type: 'regular'
      });
      codingJobUnitRepository.find
        .mockResolvedValueOnce([
          {
            coding_job_id: 1,
            workspace_id: 3,
            response_id: 99,
            person_login: 'login',
            person_code: 'code',
            person_group: '',
            booklet_name: 'booklet',
            unit_name: 'UNIT',
            unit_alias: 'ALIAS',
            variable_id: 'VAR',
            variable_anchor: 'VAR',
            is_open: false,
            code: -2,
            score: null,
            coding_issue_option: -2
          }
        ])
        .mockResolvedValueOnce([
          {
            id: 101,
            coding_job_id: 77,
            workspace_id: 3,
            response_id: 99,
            person_login: 'login',
            person_code: 'code',
            person_group: '',
            booklet_name: 'booklet',
            unit_name: 'UNIT',
            unit_alias: 'ALIAS',
            variable_id: 'VAR',
            variable_anchor: 'VAR',
            is_open: true,
            code: null,
            score: null,
            coding_issue_option: null,
            updated_at: new Date('2026-01-01T00:00:00Z')
          },
          {
            id: 102,
            coding_job_id: 78,
            workspace_id: 3,
            response_id: 99,
            person_login: 'login',
            person_code: 'code',
            person_group: '',
            booklet_name: 'booklet',
            unit_name: 'UNIT',
            unit_alias: 'ALIAS',
            variable_id: 'VAR',
            variable_anchor: 'VAR',
            is_open: false,
            code: 7,
            score: 2,
            coding_issue_option: null,
            updated_at: new Date('2026-01-02T00:00:00Z')
          }
        ]);
      codingJobRepository.find.mockResolvedValueOnce([
        {
          id: 77,
          workspace_id: 3,
          job_type: 'coding_issue_review',
          source_coding_job_id: 1,
          codingJobCoders: [{ user_id: 42 }]
        },
        {
          id: 78,
          workspace_id: 3,
          job_type: 'coding_issue_review',
          source_coding_job_id: 1,
          codingJobCoders: [{ user_id: 43 }]
        }
      ]);
    };

    arrangeReviewUnits();
    await expect(service.getOpenCodingIssueReviewResponseIds(1))
      .resolves.toEqual([]);

    arrangeReviewUnits();
    await expect(service.getResolvedCodingIssueReviewResponseIds(1))
      .resolves.toEqual([99]);
  });

  it('uses the latest open coding issue review unit for response id lookups', async () => {
    const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
    const arrangeReviewUnits = () => {
      codingJobRepository.findOne.mockResolvedValueOnce({
        id: 1,
        workspace_id: 3,
        job_type: 'regular'
      }).mockResolvedValueOnce({
        id: 1,
        workspace_id: 3,
        job_type: 'regular'
      });
      codingJobUnitRepository.find
        .mockResolvedValueOnce([
          {
            coding_job_id: 1,
            workspace_id: 3,
            response_id: 99,
            person_login: 'login',
            person_code: 'code',
            person_group: '',
            booklet_name: 'booklet',
            unit_name: 'UNIT',
            unit_alias: 'ALIAS',
            variable_id: 'VAR',
            variable_anchor: 'VAR',
            is_open: false,
            code: -2,
            score: null,
            coding_issue_option: -2
          }
        ])
        .mockResolvedValueOnce([
          {
            id: 101,
            coding_job_id: 77,
            workspace_id: 3,
            response_id: 99,
            person_login: 'login',
            person_code: 'code',
            person_group: '',
            booklet_name: 'booklet',
            unit_name: 'UNIT',
            unit_alias: 'ALIAS',
            variable_id: 'VAR',
            variable_anchor: 'VAR',
            is_open: false,
            code: 7,
            score: 2,
            coding_issue_option: null,
            updated_at: new Date('2026-01-01T00:00:00Z')
          },
          {
            id: 102,
            coding_job_id: 78,
            workspace_id: 3,
            response_id: 99,
            person_login: 'login',
            person_code: 'code',
            person_group: '',
            booklet_name: 'booklet',
            unit_name: 'UNIT',
            unit_alias: 'ALIAS',
            variable_id: 'VAR',
            variable_anchor: 'VAR',
            is_open: true,
            code: null,
            score: null,
            coding_issue_option: null,
            updated_at: new Date('2026-01-02T00:00:00Z')
          }
        ]);
      codingJobRepository.find.mockResolvedValueOnce([
        {
          id: 77,
          workspace_id: 3,
          job_type: 'coding_issue_review',
          source_coding_job_id: 1,
          codingJobCoders: [{ user_id: 42 }]
        },
        {
          id: 78,
          workspace_id: 3,
          job_type: 'coding_issue_review',
          source_coding_job_id: 1,
          codingJobCoders: [{ user_id: 43 }]
        }
      ]);
    };

    arrangeReviewUnits();
    await expect(service.getResolvedCodingIssueReviewResponseIds(1))
      .resolves.toEqual([]);

    arrangeReviewUnits();
    await expect(service.getOpenCodingIssueReviewResponseIds(1))
      .resolves.toEqual([99]);
  });

  it('keeps the source coding issue visible when a review unit has no progress', async () => {
    const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
    codingJobRepository.findOne.mockResolvedValueOnce({
      id: 1,
      workspace_id: 3,
      job_type: 'regular'
    }).mockResolvedValueOnce({
      id: 1,
      workspace_id: 3,
      job_type: 'regular'
    });
    codingJobUnitRepository.find
      .mockResolvedValueOnce([
        {
          coding_job_id: 1,
          workspace_id: 3,
          response_id: 99,
          person_login: 'login',
          person_code: 'code',
          person_group: '',
          booklet_name: 'booklet',
          unit_name: 'UNIT',
          unit_alias: 'ALIAS',
          variable_id: 'VAR',
          variable_anchor: 'VAR',
          is_open: false,
          code: -2,
          score: null,
          coding_issue_option: -2
        }
      ])
      .mockResolvedValueOnce([
        {
          coding_job_id: 77,
          workspace_id: 3,
          response_id: 99,
          person_login: 'login',
          person_code: 'code',
          person_group: '',
          booklet_name: 'booklet',
          unit_name: 'UNIT',
          unit_alias: 'ALIAS',
          variable_id: 'VAR',
          variable_anchor: 'VAR',
          is_open: false,
          code: null,
          score: null,
          coding_issue_option: null,
          notes: 'review note'
        }
      ]);
    codingJobRepository.find.mockResolvedValueOnce([
      {
        id: 77,
        workspace_id: 3,
        job_type: 'coding_issue_review',
        source_coding_job_id: 1,
        codingJobCoders: [{ user_id: 42 }]
      }
    ]);

    await expect(service.getCodingProgress(1)).resolves.toEqual({
      'login@code@booklet::booklet::UNIT::VAR': {
        id: -2,
        code: undefined,
        label: undefined,
        codingIssueOption: -2
      }
    });
  });

  it('keeps an open coding issue review visible as the source issue', async () => {
    const {
      service, codingJobRepository, codingJobUnitRepository, mockCodingScheme
    } = createJobFixture();
    codingJobRepository.findOne.mockResolvedValueOnce({
      id: 1,
      workspace_id: 3,
      job_type: 'regular'
    });
    codingJobUnitRepository.find
      .mockResolvedValueOnce([
        {
          coding_job_id: 1,
          workspace_id: 3,
          response_id: 99,
          person_login: 'login',
          person_code: 'code',
          person_group: '',
          booklet_name: 'booklet',
          unit_name: 'UNIT',
          unit_alias: 'ALIAS',
          variable_id: 'VAR',
          variable_anchor: 'VAR',
          is_open: false,
          code: 7,
          score: 2,
          coding_issue_option: -2
        }
      ])
      .mockResolvedValueOnce([
        {
          coding_job_id: 77,
          workspace_id: 3,
          response_id: 99,
          person_login: 'login',
          person_code: 'code',
          person_group: '',
          booklet_name: 'booklet',
          unit_name: 'UNIT',
          unit_alias: 'ALIAS',
          variable_id: 'VAR',
          variable_anchor: 'VAR',
          is_open: true,
          code: null,
          score: null,
          coding_issue_option: null
        }
      ]);
    codingJobRepository.find.mockResolvedValueOnce([
      {
        id: 77,
        workspace_id: 3,
        job_type: 'coding_issue_review',
        source_coding_job_id: 1,
        codingJobCoders: [{ user_id: 42 }]
      }
    ]);
    mockCodingScheme({ codeId: 7, score: 2 });

    await expect(service.getCodingProgress(1)).resolves.toEqual({
      'login@code@booklet::booklet::UNIT::VAR:open': {
        id: -1,
        code: '',
        label: 'OPEN'
      },
      'login@code@booklet::booklet::UNIT::VAR': {
        id: 7,
        code: '7',
        label: 'Code 7',
        score: 2,
        codingIssueOption: -2
      }
    });
  });

  it('enriches saved progress through the unit CodingSchemeRef instead of unit_alias', async () => {
    const {
      service, codingJobRepository, codingJobUnitRepository, fileUploadRepository
    } = createJobFixture();
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3 });
    codingJobUnitRepository.find.mockResolvedValueOnce([
      {
        person_login: 'login',
        person_code: 'code',
        booklet_name: 'booklet',
        unit_name: 'UNIT',
        variable_id: 'VAR',
        unit_alias: 'UNIT_FILE',
        is_open: false,
        code: 7,
        score: 3,
        coding_issue_option: null
      }
    ]);
    fileUploadRepository.find
      .mockResolvedValueOnce([
        {
          file_id: 'UNIT_FILE',
          data: '<Unit><CodingSchemeRef>SEPARATE_SCHEME</CodingSchemeRef></Unit>'
        }
      ])
      .mockResolvedValueOnce([
        {
          file_id: 'SEPARATE_SCHEME.VOCS',
          data: {
            variableCodings: [
              { id: 'VAR', codes: [{ id: '7', code: 'S7', label: 'Scheme 7' }] }
            ]
          }
        }
      ]);

    const progress = await service.getCodingProgress(1);

    expect(progress['login@code@booklet::booklet::UNIT::VAR']).toEqual({
      id: 7,
      code: 'S7',
      label: 'Scheme 7',
      score: 3
    });
  });

  it('enriches saved progress through coding scheme variable aliases', async () => {
    const {
      service, codingJobRepository, codingJobUnitRepository, fileUploadRepository
    } = createJobFixture();
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3 });
    codingJobUnitRepository.find.mockResolvedValueOnce([
      {
        person_login: 'login',
        person_code: 'code',
        booklet_name: 'booklet',
        unit_name: 'UNIT',
        variable_id: 'VAR_ALIAS',
        unit_alias: 'UNIT_FILE',
        is_open: false,
        code: 7,
        score: 5,
        coding_issue_option: null
      }
    ]);
    fileUploadRepository.find
      .mockResolvedValueOnce([
        {
          file_id: 'UNIT_FILE',
          data: '<Unit><CodingSchemeRef>SEPARATE_SCHEME</CodingSchemeRef></Unit>'
        }
      ])
      .mockResolvedValueOnce([
        {
          file_id: 'SEPARATE_SCHEME.VOCS',
          data: {
            variableCodings: [
              {
                id: 'SCHEME_VAR',
                alias: 'VAR_ALIAS',
                codes: [{ id: '7', code: 'S7', label: 'Scheme Alias 7' }]
              }
            ]
          }
        }
      ]);

    const progress = await service.getCodingProgress(1);

    expect(progress['login@code@booklet::booklet::UNIT::VAR_ALIAS']).toEqual({
      id: 7,
      code: 'S7',
      label: 'Scheme Alias 7',
      score: 5
    });
  });

  it('enriches saved progress for regular code id zero', async () => {
    const {
      service, codingJobRepository, codingJobUnitRepository, fileUploadRepository
    } = createJobFixture();
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3 });
    codingJobUnitRepository.find.mockResolvedValueOnce([
      {
        person_login: 'login',
        person_code: 'code',
        booklet_name: 'booklet',
        unit_name: 'UNIT',
        variable_id: 'VAR',
        unit_alias: 'UNIT_FILE',
        is_open: false,
        code: 0,
        score: 0,
        coding_issue_option: null
      }
    ]);
    fileUploadRepository.find
      .mockResolvedValueOnce([
        {
          file_id: 'UNIT_FILE',
          data: '<Unit><CodingSchemeRef>SEPARATE_SCHEME</CodingSchemeRef></Unit>'
        }
      ])
      .mockResolvedValueOnce([
        {
          file_id: 'SEPARATE_SCHEME.VOCS',
          data: {
            variableCodings: [
              { id: 'VAR', codes: [{ id: 0, code: 'S0', label: 'Scheme 0' }] }
            ]
          }
        }
      ]);

    const progress = await service.getCodingProgress(1);

    expect(progress['login@code@booklet::booklet::UNIT::VAR']).toEqual({
      id: 0,
      code: 'S0',
      label: 'Scheme 0',
      score: 0
    });
  });

  it('detects coding issues and builds bulk progress', async () => {
    const {
      fixture, service, codingJobRepository, codingJobUnitRepository
    } = createJobFixture();
    codingJobRepository.findOne.mockResolvedValueOnce({
      id: 1,
      workspace_id: 3,
      comment: null
    });
    codingJobUnitRepository.find.mockResolvedValueOnce([
      { code: 1, coding_issue_option: null },
      { code: -2, coding_issue_option: null }
    ]);
    await expect(service.hasCodingIssues(1)).resolves.toBe(true);

    codingJobRepository.find.mockResolvedValue([
      { id: 1, workspace_id: 3 },
      { id: 2, workspace_id: 3 }
    ]);
    const bulkProgressSpy = jest
      .spyOn(fixture.replay, 'getCodingProgress')
      .mockResolvedValueOnce({ a: { id: 1 } } as never)
      .mockResolvedValueOnce({ b: { id: 2 } } as never);

    try {
      await expect(service.getBulkCodingProgress([1, 2], 3)).resolves.toEqual({
        1: { a: { id: 1 } },
        2: { b: { id: 2 } }
      });
    } finally {
      bulkProgressSpy.mockRestore();
    }
  });
});
