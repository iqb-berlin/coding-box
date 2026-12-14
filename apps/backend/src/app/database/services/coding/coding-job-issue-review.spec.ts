import { createJobFixture } from './coding-job-service-test.factory';

describe('CodingJobService saving coding issue reviews', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it('stores coding issue review progress as the manager coder without changing the source unit', async () => {
    const {
      service, codingJobRepository, codingJobCoderRepository, codingJobUnitRepository, mockCodingScheme
    } = createJobFixture();
    const sourceJob = {
      id: 1,
      workspace_id: 3,
      name: 'Original job',
      description: 'description',
      showScore: true,
      allowComments: true,
      suppressGeneralInstructions: false,
      training_id: null,
      missings_profile_id: 55,
      job_definition_id: 9,
      case_ordering_mode: 'continuous',
      aggregation_enabled: true,
      aggregation_threshold: 2,
      response_matching_flags: null,
      aggregation_settings_version: 1,
      freshness_status: 'current',
      freshness_reason: null,
      status: 'review'
    };
    const sourceUnit = {
      coding_job_id: 1,
      workspace_id: 3,
      response_id: 99,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      variable_anchor: 'VAR',
      variable_bundle_id: null,
      person_login: 'login',
      person_code: 'code',
      person_group: '',
      booklet_name: 'booklet',
      is_open: false,
      code: -2,
      score: null,
      coding_issue_option: -2,
      notes: 'source note'
    };
    codingJobRepository.findOne.mockResolvedValueOnce(sourceJob).mockResolvedValueOnce(sourceJob);
    codingJobUnitRepository.findOne
      .mockResolvedValueOnce(sourceUnit)
      .mockResolvedValueOnce(null);
    codingJobRepository.find.mockResolvedValueOnce([]);
    codingJobRepository.save.mockImplementation(value => Promise.resolve({
      ...value,
      id: 77
    }));
    mockCodingScheme();

    await service.saveCodingIssueReviewProgress(1, 42, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: { id: 7 },
      notes: 'manager note'
    } as never);

    expect(codingJobRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        comment: null,
        job_type: 'coding_issue_review',
        source_coding_job_id: 1,
        reviewer_user_id: 42,
        job_definition_id: 9,
        status: 'completed'
      })
    );
    expect(codingJobCoderRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        coding_job_id: 77,
        user_id: 42
      })
    );
    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        coding_job_id: 77,
        response_id: 99,
        code: 7,
        score: 2,
        coding_issue_option: null,
        notes: 'manager note'
      })
    );
    expect(sourceUnit.code).toBe(-2);
    expect(sourceUnit.coding_issue_option).toBe(-2);
  });

  it('reuses a concurrently created coding issue review job', async () => {
    const {
      service, codingJobRepository, codingJobCoderRepository, codingJobUnitRepository, mockCodingScheme
    } = createJobFixture();
    const sourceJob = {
      id: 1,
      workspace_id: 3,
      name: 'Original job',
      description: null,
      showScore: true,
      allowComments: true,
      suppressGeneralInstructions: false,
      training_id: null,
      missings_profile_id: 55,
      job_definition_id: 9,
      case_ordering_mode: 'continuous',
      aggregation_enabled: true,
      aggregation_threshold: 2,
      response_matching_flags: null,
      aggregation_settings_version: 1,
      freshness_status: 'current',
      freshness_reason: null,
      status: 'review'
    };
    const sourceUnit = {
      coding_job_id: 1,
      workspace_id: 3,
      response_id: 99,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      variable_anchor: 'VAR',
      variable_bundle_id: null,
      person_login: 'login',
      person_code: 'code',
      person_group: '',
      booklet_name: 'booklet',
      is_open: false,
      code: -2,
      score: null,
      coding_issue_option: -2,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValueOnce(sourceJob).mockResolvedValueOnce(sourceJob);
    codingJobUnitRepository.findOne
      .mockResolvedValueOnce(sourceUnit)
      .mockResolvedValueOnce(null);
    codingJobRepository.find
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: 77,
          workspace_id: 3,
          job_type: 'coding_issue_review',
          source_coding_job_id: 1,
          reviewer_user_id: 42,
          codingJobCoders: []
        }
      ]);
    codingJobRepository.save.mockRejectedValueOnce({ code: '23505' });
    mockCodingScheme();

    await service.saveCodingIssueReviewProgress(1, 42, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: { id: 7 }
    } as never);

    expect(codingJobCoderRepository.save).not.toHaveBeenCalled();
    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        coding_job_id: 77,
        response_id: 99,
        code: 7,
        score: 2,
        coding_issue_option: null
      })
    );
  });

  it.each(['active', 'completed', 'open', 'paused'])(
    'rejects coding issue review progress for %s source jobs',
    async status => {
      const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
      codingJobRepository.findOne.mockResolvedValueOnce({
        id: 1,
        workspace_id: 3,
        status
      }).mockResolvedValueOnce({
        id: 1,
        workspace_id: 3,
        status
      });

      await expect(service.saveCodingIssueReviewProgress(1, 42, {
        testPerson: 'login@code@booklet',
        unitId: 'UNIT',
        variableId: 'VAR',
        selectedCode: { id: 7 }
      } as never)).rejects.toThrow(
        'Coding issue review can only be saved for coding jobs submitted for review'
      );
      expect(codingJobUnitRepository.findOne).not.toHaveBeenCalled();
      expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
    }
  );

  it.each(['active', 'completed', 'open', 'paused'])(
    'rejects coding issue review notes for %s source jobs',
    async status => {
      const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
      codingJobRepository.findOne.mockResolvedValueOnce({
        id: 1,
        workspace_id: 3,
        status
      }).mockResolvedValueOnce({
        id: 1,
        workspace_id: 3,
        status
      });

      await expect(service.saveCodingIssueReviewNotes(1, 42, {
        testPerson: 'login@code@booklet',
        unitId: 'UNIT',
        variableId: 'VAR',
        notes: 'note'
      })).rejects.toThrow(
        'Coding issue review can only be saved for coding jobs submitted for review'
      );
      expect(codingJobUnitRepository.findOne).not.toHaveBeenCalled();
      expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
    }
  );

  it('rejects coding issue review progress for units that do not require review', async () => {
    const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
    const sourceJob = { id: 1, workspace_id: 3, status: 'review' };
    const sourceUnit = {
      coding_job_id: 1,
      workspace_id: 3,
      response_id: 99,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      person_group: '',
      booklet_name: 'booklet',
      is_open: false,
      code: 7,
      score: 2,
      coding_issue_option: null
    };
    codingJobRepository.findOne.mockResolvedValueOnce(sourceJob).mockResolvedValueOnce(sourceJob);
    codingJobUnitRepository.findOne.mockResolvedValueOnce(sourceUnit);

    await expect(service.saveCodingIssueReviewProgress(1, 42, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: null
    } as never)).rejects.toThrow(
      'Coding issue review can only be saved for units that require review'
    );
    expect(codingJobRepository.save).not.toHaveBeenCalled();
    expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
  });

  it('rejects coding issue review notes for units that do not require review', async () => {
    const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
    const sourceJob = { id: 1, workspace_id: 3, status: 'review' };
    const sourceUnit = {
      coding_job_id: 1,
      workspace_id: 3,
      response_id: 99,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      person_group: '',
      booklet_name: 'booklet',
      is_open: false,
      code: 7,
      score: 2,
      coding_issue_option: null
    };
    codingJobRepository.findOne.mockResolvedValueOnce(sourceJob).mockResolvedValueOnce(sourceJob);
    codingJobUnitRepository.findOne.mockResolvedValueOnce(sourceUnit);

    await expect(service.saveCodingIssueReviewNotes(1, 42, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      notes: 'note'
    })).rejects.toThrow(
      'Coding issue review can only be saved for units that require review'
    );
    expect(codingJobRepository.save).not.toHaveBeenCalled();
    expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
  });

  it('does not create a blank coding issue review unit for notes-only saves', async () => {
    const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
    const sourceJob = { id: 1, workspace_id: 3, status: 'review' };
    const sourceUnit = {
      coding_job_id: 1,
      workspace_id: 3,
      response_id: 99,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      person_group: '',
      booklet_name: 'booklet',
      is_open: false,
      code: -2,
      score: null,
      coding_issue_option: -2
    };
    codingJobRepository.findOne.mockResolvedValueOnce(sourceJob).mockResolvedValueOnce(sourceJob);
    codingJobUnitRepository.findOne.mockResolvedValueOnce(sourceUnit);
    codingJobRepository.find.mockResolvedValueOnce([]);

    await service.saveCodingIssueReviewNotes(1, 42, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      notes: 'note'
    });

    expect(codingJobRepository.save).not.toHaveBeenCalled();
    expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
  });

  it('creates a coding issue review from the source code when saving notes only', async () => {
    const {
      service, codingJobRepository, codingJobCoderRepository, codingJobUnitRepository
    } = createJobFixture();
    const sourceJob = {
      id: 1,
      workspace_id: 3,
      creatorUserId: 7,
      name: 'Original job',
      description: 'description',
      showScore: true,
      allowComments: true,
      suppressGeneralInstructions: false,
      training_id: null,
      missings_profile_id: 55,
      job_definition_id: 9,
      case_ordering_mode: 'continuous',
      aggregation_enabled: true,
      aggregation_threshold: 2,
      response_matching_flags: null,
      aggregation_settings_version: 1,
      freshness_status: 'current',
      freshness_reason: null,
      status: 'review'
    };
    const sourceUnit = {
      coding_job_id: 1,
      workspace_id: 3,
      response_id: 99,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      variable_anchor: 'VAR',
      variable_bundle_id: null,
      person_login: 'login',
      person_code: 'code',
      person_group: '',
      booklet_name: 'booklet',
      is_open: false,
      code: 7,
      score: 2,
      coding_issue_option: -2,
      notes: 'source note'
    };
    codingJobRepository.findOne.mockResolvedValueOnce(sourceJob).mockResolvedValueOnce(sourceJob);
    codingJobUnitRepository.findOne
      .mockResolvedValueOnce(sourceUnit)
      .mockResolvedValueOnce(null);
    codingJobRepository.find
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    codingJobRepository.save.mockImplementation(value => Promise.resolve({
      ...value,
      id: 77
    }));

    await service.saveCodingIssueReviewNotes(1, 42, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      notes: ' manager note '
    });

    expect(codingJobRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        comment: null,
        job_type: 'coding_issue_review',
        source_coding_job_id: 1,
        reviewer_user_id: 42,
        job_definition_id: 9,
        creatorUserId: 7,
        status: 'completed'
      })
    );
    expect(codingJobCoderRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        coding_job_id: 77,
        user_id: 42
      })
    );
    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        coding_job_id: 77,
        response_id: 99,
        code: 7,
        score: 2,
        is_open: false,
        coding_issue_option: null,
        notes: 'manager note'
      })
    );
  });
});
