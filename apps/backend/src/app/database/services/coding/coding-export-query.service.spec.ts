import { Repository } from 'typeorm';
import { createCodingExportFixture } from './coding-export-test.factory';
import { toManualCodingVariablePairKey } from '../../utils/manual-coding-candidate.util';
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

function createQueryService() {
  return createCodingExportFixture(
    {} as Repository<ResponseEntity>, {} as Repository<CodingJob>, {} as Repository<CodingJobVariable>, {} as Repository<CodingJobUnit>, {} as Repository<CoderTrainingDiscussionResult>, {} as Repository<User>, {} as CodingListService, {} as WorkspaceExclusionService
  ).query;
}

describe('CodingExportQueryService', () => {
  it('uses TypeORM distinct flag for manual job variable references', async () => {
    const manualJobVariablesQuery = {
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      innerJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      distinct: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([{ unitName: 'UNIT', variableId: 'VAR' }])
    };
    const codingJobUnitRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(manualJobVariablesQuery)
    };
    const codingListService = {
      getCodingListVariables: jest.fn().mockResolvedValue([])
    };
    const workspaceExclusionService = {
      resolveExclusionsForQueries: jest.fn().mockResolvedValue({
        globalIgnoredUnits: [],
        ignoredBooklets: [],
        testletIgnoredUnits: []
      })
    };
    const { query } = createCodingExportFixture({} as Repository<ResponseEntity>,
      {} as Repository<CodingJob>,
      {} as Repository<CodingJobVariable>,
      codingJobUnitRepository as unknown as Repository<CodingJobUnit>,
      {} as Repository<CoderTrainingDiscussionResult>,
      {} as Repository<User>,
      codingListService as unknown as CodingListService,
      workspaceExclusionService as unknown as WorkspaceExclusionService
    );

    const references = await query.getManualCodingVariableSet(13);

    expect(references).toEqual(new Set([toManualCodingVariablePairKey('UNIT', 'VAR')]));
    expect(manualJobVariablesQuery.select).toHaveBeenCalledWith('cju.unit_name', 'unitName');
    expect(manualJobVariablesQuery.select).not.toHaveBeenCalledWith(
      expect.stringContaining('DISTINCT'),
      expect.anything()
    );
    expect(manualJobVariablesQuery.distinct).toHaveBeenCalledWith(true);
  });

  it('includes selected training job variables in manual-only export references', async () => {
    const trainingOnlyVariable = {
      unitName: 'TRAINING_UNIT',
      // Keep an id ending in 0 because these can be absent from the coding-list-derived manual set.
      variableId: '10'
    };
    const manualJobVariablesQuery = {
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      innerJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      distinct: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([trainingOnlyVariable])
    };
    const codingJobUnitRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(manualJobVariablesQuery)
    };
    const codingListService = {
      getCodingListVariables: jest.fn().mockResolvedValue([])
    };
    const workspaceExclusionService = {
      resolveExclusionsForQueries: jest.fn().mockResolvedValue({
        globalIgnoredUnits: [],
        ignoredBooklets: [],
        testletIgnoredUnits: []
      })
    };
    const { query } = createCodingExportFixture({} as Repository<ResponseEntity>,
      {} as Repository<CodingJob>,
      {} as Repository<CodingJobVariable>,
      codingJobUnitRepository as unknown as Repository<CodingJobUnit>,
      {} as Repository<CoderTrainingDiscussionResult>,
      {} as Repository<User>,
      codingListService as unknown as CodingListService,
      workspaceExclusionService as unknown as WorkspaceExclusionService
    );

    const references = await query.getManualCodingVariableSet(13, undefined, [21]);

    expect(references).toEqual(new Set([toManualCodingVariablePairKey('TRAINING_UNIT', '10')]));
    expect(manualJobVariablesQuery.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('cj.training_id IN (:...coderTrainingIds)'),
      { coderTrainingIds: [21] }
    );
    expect(manualJobVariablesQuery.andWhere).not.toHaveBeenCalledWith('cj.training_id IS NULL');
  });

  it('ignores invalid job/training/coder filter ids', () => {
    const query = createQueryService();
    const queryBuilder = {
      andWhere: jest.fn().mockReturnThis()
    };

    query.applyJobFilters(
      queryBuilder,
      [Number.NaN, -2, 0],
      [Number.NaN, -1],
      [0, -3]
    );

    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      '(cj.job_type IS NULL OR cj.job_type != :codingExportReviewJobType)',
      { codingExportReviewJobType: 'coding_issue_review' }
    );
  });

  it('applies normalized scoped filters for job/training/coder ids', () => {
    const query = createQueryService();
    const queryBuilder = {
      andWhere: jest.fn().mockReturnThis()
    };

    query.applyJobFilters(
      queryBuilder,
      [1, 1, Number.NaN, -1],
      [3, 3, 0],
      [7, 7, Number.NaN]
    );

    expect(queryBuilder.andWhere).toHaveBeenNthCalledWith(
      1,
      '(cj.job_type IS NULL OR cj.job_type != :codingExportReviewJobType)',
      { codingExportReviewJobType: 'coding_issue_review' }
    );
    expect(queryBuilder.andWhere).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('cj.job_definition_id IN (:...jobDefinitionIds)'),
      { jobDefinitionIds: [1], coderTrainingIds: [3] }
    );
    expect(queryBuilder.andWhere.mock.calls[1][0]).toContain('coding_job_variable_bundle');
    expect(queryBuilder.andWhere.mock.calls[1][0]).toContain('cj.training_id IN (:...coderTrainingIds)');
    expect(queryBuilder.andWhere).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('EXISTS'),
      { coderIds: [7] }
    );
  });

  it('applies only job-definition filter when only job ids are selected', () => {
    const query = createQueryService();
    const queryBuilder = {
      andWhere: jest.fn().mockReturnThis()
    };

    query.applyJobFilters(queryBuilder, [11], undefined, undefined);

    expect(queryBuilder.andWhere).toHaveBeenCalledTimes(2);
    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      '(cj.job_type IS NULL OR cj.job_type != :codingExportReviewJobType)',
      { codingExportReviewJobType: 'coding_issue_review' }
    );
    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('coding_job_variable_bundle'),
      { jobDefinitionIds: [11] }
    );
  });

  it('narrows legacy bundle job-definition filters to the current coding-job unit when an alias is provided', () => {
    const query = createQueryService();
    const queryBuilder = {
      andWhere: jest.fn().mockReturnThis()
    };

    query.applyJobFilters(queryBuilder, [11], undefined, undefined, 'cju');

    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('scope_vb.variables'),
      { jobDefinitionIds: [11] }
    );
    expect(queryBuilder.andWhere.mock.calls[1][0]).toContain('variable_bundle scope_vb');
    expect(queryBuilder.andWhere.mock.calls[1][0]).toContain('cju.unit_name');
    expect(queryBuilder.andWhere.mock.calls[1][0]).toContain('cju.variable_id');
  });

  it('applies only training filter when only training ids are selected', () => {
    const query = createQueryService();
    const queryBuilder = {
      andWhere: jest.fn().mockReturnThis()
    };

    query.applyJobFilters(queryBuilder, undefined, [22], undefined);

    expect(queryBuilder.andWhere).toHaveBeenCalledTimes(2);
    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      '(cj.job_type IS NULL OR cj.job_type != :codingExportReviewJobType)',
      { codingExportReviewJobType: 'coding_issue_review' }
    );
    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      '(cj.training_id IN (:...coderTrainingIds))',
      { coderTrainingIds: [22] }
    );
  });

  it('applies only coder filter when only coder ids are selected', () => {
    const query = createQueryService();
    const queryBuilder = {
      andWhere: jest.fn().mockReturnThis()
    };

    query.applyJobFilters(queryBuilder, undefined, undefined, [33]);

    expect(queryBuilder.andWhere).toHaveBeenCalledTimes(2);
    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      '(cj.job_type IS NULL OR cj.job_type != :codingExportReviewJobType)',
      { codingExportReviewJobType: 'coding_issue_review' }
    );
    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('EXISTS'),
      { coderIds: [33] }
    );
  });

  it('keeps stored discussion manager names when manager users cannot be resolved', async () => {
    const discussionResult = {
      training_id: 5,
      response_id: 100,
      code: 2,
      score: 1,
      notes: 'Stored note',
      manager_user_id: 12,
      manager_name: 'Stored Manager',
      updated_at: new Date('2026-04-14T11:00:00.000Z')
    };
    const discussionResultRepository = {
      find: jest.fn().mockResolvedValue([discussionResult])
    };
    const userRepository = {
      findBy: jest.fn().mockResolvedValue([])
    };

    const { query } = createCodingExportFixture({} as Repository<ResponseEntity>,
      {} as Repository<CodingJob>,
      {} as Repository<CodingJobVariable>,
      {} as Repository<CodingJobUnit>,
      discussionResultRepository as unknown as Repository<CoderTrainingDiscussionResult>,
      userRepository as unknown as Repository<User>,
      {} as CodingListService,
      {} as WorkspaceExclusionService
    );

    const discussionResults = await query.getTrainingDiscussionResultsMap(7, [5], [100]);

    expect(discussionResults.get('5|100')).toMatchObject({
      code: 2,
      score: 1,
      notes: 'Stored note',
      managerUsername: 'Stored Manager',
      updatedAt: discussionResult.updated_at
    });
    expect(userRepository.findBy).toHaveBeenCalledTimes(1);
  });

  it('combines job/training scope with coder filter when all are selected', () => {
    const query = createQueryService();
    const queryBuilder = {
      andWhere: jest.fn().mockReturnThis()
    };

    query.applyJobFilters(queryBuilder, [44], [55], [66]);

    expect(queryBuilder.andWhere).toHaveBeenCalledTimes(3);
    expect(queryBuilder.andWhere).toHaveBeenNthCalledWith(
      1,
      '(cj.job_type IS NULL OR cj.job_type != :codingExportReviewJobType)',
      { codingExportReviewJobType: 'coding_issue_review' }
    );
    expect(queryBuilder.andWhere).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('cj.job_definition_id IN (:...jobDefinitionIds)'),
      { jobDefinitionIds: [44], coderTrainingIds: [55] }
    );
    expect(queryBuilder.andWhere.mock.calls[1][0]).toContain('coding_job_variable_bundle');
    expect(queryBuilder.andWhere.mock.calls[1][0]).toContain('cj.training_id IN (:...coderTrainingIds)');
    expect(queryBuilder.andWhere).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('EXISTS'),
      { coderIds: [66] }
    );
  });
});
