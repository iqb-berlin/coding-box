import { BadRequestException } from '@nestjs/common';
import { createJobFixture } from './coding-job-service-test.factory';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';

describe('CodingJobService saving progress and notes', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it('saves progress for coded and reopened units', async () => {
    const {
      fixture, service, codingJobRepository, codingJobUnitRepository, mockCodingScheme
    } = createJobFixture();
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: true,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    mockCodingScheme();
    (
      fixture.progress as unknown as { checkAndUpdateCodingJobCompletion: jest.Mock }
    ).checkAndUpdateCodingJobCompletion = jest.fn();

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: { id: 7, score: 2, codingIssueOption: -1 },
      notes: 'note'
    } as never, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 7,
        score: 2,
        coding_issue_option: -1,
        notes: 'note',
        is_open: false
      })
    );

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: { id: 7 },
      isOpen: true
    } as never, 7);

    expect(codingJobUnitRepository.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        code: null,
        score: null,
        coding_issue_option: null,
        is_open: true
      })
    );
  });

  it.each(['review', 'results_applied'])(
    'rejects saving progress for %s coding jobs',
    async status => {
      const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
      codingJobRepository.findOne.mockResolvedValue({
        id: 1,
        workspace_id: 3,
        status
      });

      await expect(
        service.saveCodingProgress(1, {
          testPerson: 'login@code@booklet',
          unitId: 'UNIT',
          variableId: 'VAR',
          selectedCode: { id: 7 }
        } as never, 7)
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(codingJobUnitRepository.findOne).not.toHaveBeenCalled();
      expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
    }
  );

  it('saves a selected code when clients explicitly send isOpen false', async () => {
    const {
      fixture, service, codingJobRepository, codingJobUnitRepository, mockCodingScheme
    } = createJobFixture();
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: true,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    mockCodingScheme();
    (
      fixture.progress as unknown as { checkAndUpdateCodingJobCompletion: jest.Mock }
    ).checkAndUpdateCodingJobCompletion = jest.fn();

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: { id: 7, score: 2 },
      isOpen: false
    } as never, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 7,
        score: 2,
        is_open: false
      })
    );
  });

  it('clears saved progress when selectedCode is null', async () => {
    const {
      fixture, service, codingJobRepository, codingJobUnitRepository
    } = createJobFixture();
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: true,
      code: 7,
      score: 2,
      coding_issue_option: -1,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    (
      fixture.progress as unknown as { checkAndUpdateCodingJobCompletion: jest.Mock }
    ).checkAndUpdateCodingJobCompletion = jest.fn();

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: null
    } as never, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        code: null,
        score: null,
        coding_issue_option: null,
        is_open: false
      })
    );
  });

  it.each([
    { id: -2, codingIssueOption: -2 },
    { id: 7, codingIssueOption: -1 }
  ])(
    'rejects comment-bound coding issue options when comments are disabled',
    async selectedCode => {
      const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
      const job = { id: 1, workspace_id: 3, allowComments: false };
      const unit = {
        coding_job_id: 1,
        unit_name: 'UNIT',
        variable_id: 'VAR',
        person_login: 'login',
        person_code: 'code',
        booklet_name: 'booklet',
        is_open: false,
        code: null,
        score: null,
        coding_issue_option: null,
        notes: null
      };
      codingJobRepository.findOne.mockResolvedValue(job);
      codingJobUnitRepository.findOne.mockResolvedValue(unit);

      await expect(
        service.saveCodingProgress(1, {
          testPerson: 'login@code@booklet',
          unitId: 'UNIT',
          variableId: 'VAR',
          selectedCode
        } as never, 7)
      ).rejects.toThrow(
        'Coding issue options requiring comments are disabled for this coding job'
      );

      expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
    }
  );

  it('rejects code-assignment-uncertain without a regular code', async () => {
    const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
    const job = { id: 1, workspace_id: 3, allowComments: true };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);

    await expect(
      service.saveCodingProgress(1, {
        testPerson: 'login@code@booklet',
        unitId: 'UNIT',
        variableId: 'VAR',
        selectedCode: { id: -1, codingIssueOption: -1 }
      } as never, 7)
    ).rejects.toThrow('Code assignment uncertain requires a regular code');

    expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
  });

  it('rejects code-assignment-uncertain attached to a non-regular code', async () => {
    const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
    const job = { id: 1, workspace_id: 3, allowComments: true };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: 'needs a new code'
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);

    await expect(
      service.saveCodingProgress(1, {
        testPerson: 'login@code@booklet',
        unitId: 'UNIT',
        variableId: 'VAR',
        selectedCode: { id: -2, codingIssueOption: -1 }
      } as never, 7)
    ).rejects.toThrow('Code assignment uncertain requires a regular code');

    expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
  });

  it('rejects new-code-needed without coder notes', async () => {
    const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
    const job = { id: 1, workspace_id: 3, allowComments: true };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);

    await expect(
      service.saveCodingProgress(1, {
        testPerson: 'login@code@booklet',
        unitId: 'UNIT',
        variableId: 'VAR',
        selectedCode: { id: -2, codingIssueOption: -2 }
      } as never, 7)
    ).rejects.toThrow('New code needed requires coder notes');

    expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
  });

  it('accepts new-code-needed when coder notes already exist', async () => {
    const {
      fixture, service, codingJobRepository, codingJobUnitRepository
    } = createJobFixture();
    const job = { id: 1, workspace_id: 3, allowComments: true };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: 'needs a new code'
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    (
      fixture.progress as unknown as { checkAndUpdateCodingJobCompletion: jest.Mock }
    ).checkAndUpdateCodingJobCompletion = jest.fn();

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: { id: -2, codingIssueOption: -2 }
    } as never, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        code: -2,
        score: null,
        coding_issue_option: -2,
        notes: 'needs a new code'
      })
    );
  });

  it('rejects new-code-needed when progress explicitly clears existing coder notes', async () => {
    const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
    const job = { id: 1, workspace_id: 3, allowComments: true };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: 'old note'
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);

    await expect(
      service.saveCodingProgress(1, {
        testPerson: 'login@code@booklet',
        unitId: 'UNIT',
        variableId: 'VAR',
        selectedCode: { id: -2, codingIssueOption: -2 },
        notes: null
      } as never, 7)
    ).rejects.toThrow('New code needed requires coder notes');

    expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
  });

  it('rejects unsupported negative coding issue codes', async () => {
    const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);

    await expect(
      service.saveCodingProgress(1, {
        testPerson: 'login@code@booklet',
        unitId: 'UNIT',
        variableId: 'VAR',
        selectedCode: { id: -99 }
      } as never, 7)
    ).rejects.toThrow('Unsupported coding issue code');

    expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
  });

  it('rejects unknown positive code ids for the coding scheme variable', async () => {
    const {
      service, codingJobRepository, codingJobUnitRepository, mockCodingScheme
    } = createJobFixture();
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    mockCodingScheme({ codeId: 7, score: 2 });

    await expect(
      service.saveCodingProgress(1, {
        testPerson: 'login@code@booklet',
        unitId: 'UNIT',
        variableId: 'VAR',
        selectedCode: { id: 999 }
      } as never, 7)
    ).rejects.toThrow('Unsupported code for variable VAR: 999');

    expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
  });

  it.each([
    { manualInstruction: '', label: 'empty' },
    { manualInstruction: '   ', label: 'whitespace-only' },
    {
      manualInstruction: '<p style="margin-top: 0; min-height: 1em"></p>',
      label: 'visually empty HTML'
    },
    { manualInstruction: null, label: 'missing' }
  ])(
    'rejects positive selected codes with $label manual instructions',
    async ({ manualInstruction }) => {
      const {
        service, codingJobRepository, codingJobUnitRepository, mockCodingScheme
      } = createJobFixture();
      const job = { id: 1, workspace_id: 3 };
      const unit = {
        coding_job_id: 1,
        unit_name: 'UNIT',
        unit_alias: 'ALIAS',
        variable_id: 'VAR',
        person_login: 'login',
        person_code: 'code',
        booklet_name: 'booklet',
        is_open: false,
        code: null,
        score: null,
        coding_issue_option: null,
        notes: null
      };
      codingJobRepository.findOne.mockResolvedValue(job);
      codingJobUnitRepository.findOne.mockResolvedValue(unit);
      mockCodingScheme({ codeId: 7, score: 2, manualInstruction });

      await expect(
        service.saveCodingProgress(1, {
          testPerson: 'login@code@booklet',
          unitId: 'UNIT',
          variableId: 'VAR',
          selectedCode: { id: 7 }
        } as never, 7)
      ).rejects.toThrow('Code is not available for manual coding: 7');

      expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
    }
  );

  it('rejects review codes without visible manual instructions', async () => {
    const { service, mockCodingScheme } = createJobFixture();
    const unit = {
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR'
    };
    mockCodingScheme({
      codeId: 7,
      score: 2,
      manualInstruction: '<p style="min-height: 1em"></p>'
    });

    await expect(
      service.getSelectableReviewCodeForUnit(unit as CodingJobUnit, 3, 7)
    ).rejects.toThrow('Code is not available for manual review: 7');
  });

  it('returns the server-derived score for a manually selectable review code', async () => {
    const { service, mockCodingScheme } = createJobFixture();
    const unit = {
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR'
    };
    mockCodingScheme({ codeId: 7, score: 2, manualInstruction: '<p>Review</p>' });

    await expect(
      service.getSelectableReviewCodeForUnit(unit as CodingJobUnit, 3, 7)
    ).resolves.toEqual({ code: 7, label: 'Code 7', score: 2 });
  });

  it.each([
    ['text', '<p>Manual instruction</p>'],
    ['image only', '<img src="data:image/png;base64,AAAA" alt="Bildinstruktion">'],
    ['URL-encoded SVG', '<img src="data:image/svg+xml,%3Csvg%2F%3E">'],
    ['folded PNG', '<img src="data:image/png;base64,AA\nAA">'],
    ['formula only', '<span class="iqb-math-formula" data-latex="x^2"></span>']
  ])('uses the coding scheme score when saving a code with a %s instruction', async (_label, manualInstruction) => {
    const {
      fixture, service, codingJobRepository, codingJobUnitRepository, mockCodingScheme
    } = createJobFixture();
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    mockCodingScheme({ codeId: 7, score: 2, manualInstruction });
    (
      fixture.progress as unknown as { checkAndUpdateCodingJobCompletion: jest.Mock }
    ).checkAndUpdateCodingJobCompletion = jest.fn();

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: { id: 7, score: 999 }
    } as never, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 7,
        score: 2,
        is_open: false
      })
    );
  });

  it('validates selected codes through the unit CodingSchemeRef instead of unit_alias', async () => {
    const {
      fixture, service, codingJobRepository, codingJobUnitRepository, mockCodingScheme
    } = createJobFixture();
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      unit_alias: 'UNIT_FILE',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    mockCodingScheme({
      unitFileId: 'UNIT_FILE',
      schemeRef: 'SEPARATE_SCHEME',
      fileId: 'SEPARATE_SCHEME.VOCS',
      codeId: 7,
      score: 3
    });
    (
      fixture.progress as unknown as { checkAndUpdateCodingJobCompletion: jest.Mock }
    ).checkAndUpdateCodingJobCompletion = jest.fn();

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: { id: 7, score: 999 }
    } as never, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 7,
        score: 3,
        is_open: false
      })
    );
  });

  it('validates selected codes through coding scheme variable aliases', async () => {
    const {
      fixture, service, codingJobRepository, codingJobUnitRepository, mockCodingScheme
    } = createJobFixture();
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      unit_alias: 'UNIT_FILE',
      variable_id: 'VAR_ALIAS',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    mockCodingScheme({
      unitFileId: 'UNIT_FILE',
      schemeRef: 'SEPARATE_SCHEME',
      fileId: 'SEPARATE_SCHEME.VOCS',
      variableId: 'SCHEME_VAR',
      variableAlias: 'VAR_ALIAS',
      codeId: 7,
      score: 5
    });
    (
      fixture.progress as unknown as { checkAndUpdateCodingJobCompletion: jest.Mock }
    ).checkAndUpdateCodingJobCompletion = jest.fn();

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR_ALIAS',
      selectedCode: { id: 7, score: 999 }
    } as never, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 7,
        score: 5,
        is_open: false
      })
    );
  });

  it('prefers coding scheme aliases over colliding technical ids when saving progress', async () => {
    const {
      fixture, service, codingJobRepository, codingJobUnitRepository, fileUploadRepository
    } = createJobFixture();
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'DHB003',
      unit_alias: 'DHB003',
      variable_id: '04',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    fileUploadRepository.find
      .mockResolvedValueOnce([
        {
          file_id: 'DHB003',
          data: '<Unit><CodingSchemeRef>DHB003</CodingSchemeRef></Unit>'
        }
      ])
      .mockResolvedValueOnce([
        {
          file_id: 'DHB003.VOCS',
          data: {
            variableCodings: [
              {
                id: '04',
                alias: '02',
                codes: [
                  {
                    id: 2,
                    code: '2',
                    label: 'Visible 02',
                    score: 2,
                    manualInstruction: '<p>Manual 02</p>'
                  }
                ]
              },
              {
                id: '07',
                alias: '04',
                codes: [
                  {
                    id: 4,
                    code: '4',
                    label: 'Visible 04',
                    score: 4,
                    manualInstruction: '<p>Manual 04</p>'
                  }
                ]
              }
            ]
          }
        }
      ]);
    (
      fixture.progress as unknown as { checkAndUpdateCodingJobCompletion: jest.Mock }
    ).checkAndUpdateCodingJobCompletion = jest.fn();

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@booklet',
      unitId: 'DHB003',
      variableId: '04',
      selectedCode: { id: 4, score: 999 }
    } as never, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 4,
        score: 4,
        is_open: false
      })
    );
  });

  it('uses the group segment when saving grouped test person progress', async () => {
    const {
      fixture, service, codingJobRepository, codingJobUnitRepository, mockCodingScheme
    } = createJobFixture();
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      person_group: 'group',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    mockCodingScheme();
    (
      fixture.progress as unknown as { checkAndUpdateCodingJobCompletion: jest.Mock }
    ).checkAndUpdateCodingJobCompletion = jest.fn();

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@group@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: { id: 7 }
    } as never, 7);

    expect(codingJobUnitRepository.findOne).toHaveBeenCalledWith({
      lock: { mode: 'pessimistic_write' },
      where: expect.objectContaining({
        person_login: 'login',
        person_code: 'code',
        person_group: 'group',
        booklet_name: 'booklet'
      })
    });
  });

  it('saves notes without changing code progress', async () => {
    const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      person_group: 'group',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);

    await service.saveCodingNotes(1, {
      testPerson: 'login@code@group@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      notes: ' remember '
    }, 7);

    expect(codingJobUnitRepository.findOne).toHaveBeenCalledWith({
      lock: { mode: 'pessimistic_write' },
      where: expect.objectContaining({
        person_login: 'login',
        person_code: 'code',
        person_group: 'group',
        booklet_name: 'booklet'
      })
    });
    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        notes: 'remember',
        code: null,
        score: null,
        coding_issue_option: null
      })
    );
    expect(codingJobRepository.update).not.toHaveBeenCalled();
  });

  it('clears new-code-needed progress and reopens a completed job when required notes are deleted', async () => {
    const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
    const job = { id: 1, workspace_id: 3, status: 'completed' };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      person_group: 'group',
      booklet_name: 'booklet',
      is_open: false,
      code: -2,
      score: null,
      coding_issue_option: -2,
      notes: 'needs a new code'
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);

    await service.saveCodingNotes(1, {
      testPerson: 'login@code@group@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      notes: '   '
    }, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        notes: null,
        code: null,
        score: null,
        coding_issue_option: null,
        is_open: false
      })
    );
    expect(codingJobRepository.update).toHaveBeenCalledWith(1, { status: 'active' });
  });

  it('keeps regular progress and clears only new-code-needed marker when required notes are deleted', async () => {
    const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
    const job = { id: 1, workspace_id: 3, status: 'completed' };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      person_group: 'group',
      booklet_name: 'booklet',
      is_open: false,
      code: 7,
      score: 1,
      coding_issue_option: -2,
      notes: 'needs a new code'
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);

    await service.saveCodingNotes(1, {
      testPerson: 'login@code@group@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      notes: '   '
    }, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        notes: null,
        code: 7,
        score: 1,
        coding_issue_option: null,
        is_open: false
      })
    );
    expect(codingJobRepository.update).not.toHaveBeenCalled();
  });

  it.each(['review', 'results_applied'])(
    'rejects saving notes for %s coding jobs',
    async status => {
      const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
      codingJobRepository.findOne.mockResolvedValue({
        id: 1,
        workspace_id: 3,
        status
      });

      await expect(
        service.saveCodingNotes(1, {
          testPerson: 'login@code@group@booklet',
          unitId: 'UNIT',
          variableId: 'VAR',
          notes: 'remember'
        }, 7)
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(codingJobUnitRepository.findOne).not.toHaveBeenCalled();
      expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
    }
  );

  it('does not create a discussion result when saving progress for a training job', async () => {
    const {
      fixture, service, codingJobRepository, codingJobUnitRepository, mockCodingScheme
    } = createJobFixture();
    const trainingJob = { id: 1, workspace_id: 3, training_id: 42 };
    const unit = {
      coding_job_id: 1,
      response_id: 99,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: true,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(trainingJob);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    mockCodingScheme();
    (
      fixture.progress as unknown as { checkAndUpdateCodingJobCompletion: jest.Mock }
    ).checkAndUpdateCodingJobCompletion = jest.fn();

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: { id: 7, score: 2 }
    } as never, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 7,
        score: 2,
        is_open: false
      })
    );
    expect(service).not.toHaveProperty('discussionResultRepository');
  });
});
