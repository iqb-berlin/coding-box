import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { PersonalCodingJobsController } from './personal-coding-jobs.controller';

describe('PersonalCodingJobsController', () => {
  const request = { user: { userId: 7 } };
  const getPersonalCodingJobs = jest.fn();
  const getUserWorkspaces = jest.fn();
  const controller = new PersonalCodingJobsController(
    { getPersonalCodingJobs } as never, { getUserWorkspaces } as never
  );

  beforeEach(() => {
    jest.clearAllMocks();
    getUserWorkspaces.mockResolvedValue([1, 2]);
    getPersonalCodingJobs.mockResolvedValue({ data: [], total: 0 });
  });

  it('uses the current user, preserves selection order and deduplicates memberships', async () => {
    await controller.list(request, '2,1,2', 3, 10, 'open', 'job');
    expect(getUserWorkspaces).toHaveBeenCalledWith(7);
    expect(getPersonalCodingJobs).toHaveBeenCalledWith([2, 1], 7, 3, 10, { status: 'open', jobName: 'job' });
  });

  it('rejects a selection if any membership is missing or revoked', async () => {
    await expect(controller.list(request, '1,3', 1, 10)).rejects.toThrow(ForbiddenException);
    expect(getPersonalCodingJobs).not.toHaveBeenCalled();
  });

  it('requires a current user', async () => {
    await expect(controller.list({}, '1', 1, 10)).rejects.toThrow(UnauthorizedException);
    expect(getPersonalCodingJobs).not.toHaveBeenCalled();
  });

  it.each([['', 1, 10], ['1,', 1, 10], ['1', 0, 10], ['1', 1, 101]])(
    'rejects invalid workspace or page arguments %s %i %i', async (ids, page, limit) => {
      await expect(controller.list(request, ids, page, limit)).rejects.toThrow(BadRequestException);
      expect(getPersonalCodingJobs).not.toHaveBeenCalled();
    }
  );
});
