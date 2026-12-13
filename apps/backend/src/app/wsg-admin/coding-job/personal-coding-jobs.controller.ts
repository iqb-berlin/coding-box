import {
  BadRequestException, Controller, DefaultValuePipe, ForbiddenException, Get,
  ParseIntPipe, Query, Req, UnauthorizedException, UseGuards
} from '@nestjs/common';
import {
  ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags
} from '@nestjs/swagger';
import type { PersonalCodingJobsPage } from '../../../../../../api-dto/coding/coding-job-response';
import { CodingJobDto } from '../../admin/coding-job/dto/coding-job.dto';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { CodingJobService } from '../../database/services/coding';
import { UsersService } from '../../database/services/users';

@ApiTags('Personal Coding Jobs')
@Controller('wsg-admin/coding-jobs')
export class PersonalCodingJobsController {
  constructor(
    private readonly jobs: CodingJobService,
    private readonly users: UsersService
  ) {}

  @Get('mine')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List my assigned jobs across active workspace memberships' })
  @ApiOkResponse({ description: 'One page of assigned jobs and totals across all filtered jobs.' })
  async list(
    @Req() req: { user?: { userId?: number } },
    @Query('workspaceIds') workspaceIds: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
    @Query('status') status?: string,
    @Query('jobName') jobName?: string
  ): Promise<PersonalCodingJobsPage<CodingJobDto>> {
    const userId = req.user?.userId;
    if (!userId || !Number.isSafeInteger(userId) || userId < 1) throw new UnauthorizedException();
    if (typeof workspaceIds !== 'string' || !/^[1-9]\d*(,[1-9]\d*)*$/.test(workspaceIds) ||
      !Number.isSafeInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
      (status !== undefined && typeof status !== 'string') ||
      (jobName !== undefined && typeof jobName !== 'string')) {
      throw new BadRequestException('Invalid workspace selection or job filter');
    }
    const ids = Array.from(new Set(workspaceIds.split(',').map(Number)));
    // No single :workspace_id route parameter. Validate the complete selection
    // against current memberships, never against client-supplied access data.
    const allowed = new Set(await this.users.getUserWorkspaces(userId));
    if (ids.some(id => !allowed.has(id))) throw new ForbiddenException('Workspace access denied');

    const result = await this.jobs.getPersonalCodingJobs(ids, userId, page, limit, { status, jobName });
    return {
      ...result,
      data: result.data.map(job => CodingJobDto.fromEntity(
        job, job.assignedCoders, job.assignedVariables, job.assignedVariableBundles
      ))
    };
  }
}
