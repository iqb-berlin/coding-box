import { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { AuthService } from '../../auth/service/auth.service';
import {
  AutoCodingRunGuardService,
  CodingFreshnessService,
  CodingJobService,
  CodingProcessService,
  CodingProgressService,
  CodingReadinessService,
  CodingResponseQueryService,
  CodingResultsService,
  CodingStatisticsService,
  DoubleCodingReviewQueryService
} from '../../database/services/coding';
import { CohensKappaExportService } from '../../database/services/coding/cohens-kappa-export.service';
import { CohensKappaStatisticsService } from '../../database/services/coding/cohens-kappa-statistics.service';
import { BullJobManagementService } from '../../database/services/jobs';
import { PersonService } from '../../database/services/test-results';
import { UsersService } from '../../database/services/users/users.service';
import { JobQueueService } from '../../job-queue/job-queue.service';
import { DistributionPreviewLimiterService } from '../workspace-coding/distribution-preview-limiter.service';
import { WorkspaceCodingController } from './workspace-coding.controller';
import { WorkspaceCodingJobController } from './workspace-coding-job.controller';
import { WorkspaceCodingStatisticsController } from './workspace-coding-statistics.controller';

describe('Autocoding HTTP permissions', () => {
  let app: INestApplication;
  let origin: string;
  const workspaceId = 17;
  const accessLevels = new Map([[11, 1], [12, 2], [13, 3]]);
  const adminUserId = 21;
  const codingStarted = { totalResponses: 0, statusCounts: {}, jobId: 'coding-job' };
  const coding = {
    startAutocoding: jest.fn().mockResolvedValue(codingStarted),
    codeTestPersons: jest.fn().mockResolvedValue(codingStarted),
    codeUnitIds: jest.fn().mockResolvedValue(codingStarted)
  };
  const jobs = {
    resumeJob: jest.fn().mockResolvedValue({ success: true }),
    restartJob: jest.fn().mockResolvedValue({ success: true, jobId: 'new-job' })
  };
  const queue = { assertNoDependencyConflicts: jest.fn() };
  const freshness = {
    getScope: jest.fn().mockResolvedValue({
      unitIds: [1], personIds: [7], groupNames: ['A'], unitCount: 1, personCount: 1, currentRevision: 1
    })
  };
  const autoCodingRunGuard = { assertAutoCodingRunCanStart: jest.fn() };
  const operations = [...Object.values(coding), ...Object.values(jobs)];
  const routes = [
    {
      path: '',
      method: 'POST',
      status: 201,
      operation: coding.startAutocoding,
      body: { selection: { personIds: [7] }, autoCoderRun: 1 }
    },
    {
      path: '?testPersons=7&autoCoderRun=1', method: 'GET', status: 200, operation: coding.codeTestPersons
    },
    {
      path: '/freshness/code', method: 'POST', status: 201, operation: coding.codeUnitIds, body: { version: 'v1' }
    },
    {
      path: '/job/failed-job/restart', method: 'POST', status: 200, operation: jobs.restartJob
    },
    {
      path: '/job/paused-job/resume', method: 'POST', status: 200, operation: jobs.resumeJob
    }
  ];

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [WorkspaceCodingController, WorkspaceCodingStatisticsController, WorkspaceCodingJobController],
      providers: [
        { provide: CodingProcessService, useValue: coding },
        { provide: BullJobManagementService, useValue: jobs },
        { provide: JobQueueService, useValue: queue },
        { provide: AutoCodingRunGuardService, useValue: autoCodingRunGuard },
        { provide: CodingFreshnessService, useValue: freshness },
        {
          provide: AuthService,
          useValue: {
            canAccessWorkSpace: (id: number, requestedWorkspaceId: number) => requestedWorkspaceId === workspaceId &&
              (accessLevels.has(id) || id === adminUserId)
          }
        },
        {
          provide: UsersService,
          useValue: {
            getUserIsAdmin: (id: number) => id === adminUserId,
            getUserAccessLevel: (id: number) => accessLevels.get(id) ?? null
          }
        },
        ...[
          CodingJobService, CodingResponseQueryService, CodingResultsService, CodingStatisticsService, PersonService,
          CodingProgressService, DoubleCodingReviewQueryService, CodingReadinessService, CohensKappaStatisticsService,
          CohensKappaExportService, DistributionPreviewLimiterService
        ].map(provide => ({ provide, useValue: {} }))
      ]
    }).overrideGuard(JwtAuthGuard).useValue({
      canActivate: (context: ExecutionContext) => {
        const request = context.switchToHttp().getRequest();
        request.user = { id: Number(request.headers['x-test-user-id']) };
        return true;
      }
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    origin = await app.getUrl();
  });

  beforeEach(() => jest.clearAllMocks());
  afterAll(async () => app?.close());

  function sendRequest(userId: number, { method, path, body }: typeof routes[number]) {
    return fetch(`${origin}/api/admin/workspace/${workspaceId}/coding${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-test-user-id': String(userId) },
      body: JSON.stringify(body)
    });
  }

  describe.each(routes)('$method /coding$path', route => {
    it.each([11, 12])('rejects workspace member %s before invoking any processing', async userId => {
      const response = await sendRequest(userId, route);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        message: `Access level 3 required. Current user has level ${accessLevels.get(userId)}`
      });
      operations.forEach(operation => expect(operation).not.toHaveBeenCalled());
      expect(queue.assertNoDependencyConflicts).not.toHaveBeenCalled();
      expect(freshness.getScope).not.toHaveBeenCalled();
    });

    it.each([
      ['a study manager', 13],
      ['a system administrator without a workspace role', adminUserId]
    ])('accepts %s', async (_role, userId) => {
      const response = await sendRequest(userId, route);
      expect(response.status).toBe(route.status);
      expect(route.operation).toHaveBeenCalledTimes(1);
    });
  });
});
