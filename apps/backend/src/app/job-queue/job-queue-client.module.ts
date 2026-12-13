import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobQueueService } from './job-queue.service';
import { AnalysisQueueService } from './analysis-queue.service';
import { CodingResultsQueueService } from './coding-results-queue.service';
import { CodingResetQueueService } from './coding-reset-queue.service';
import { DataExportQueueService } from './data-export-queue.service';
import { ExportJobCancellation } from './export-job-cancellation';
import { WorkspaceJobService, workspaceJobQueuesProvider } from './workspace-job.service';
import { createJobQueueOptions, JOB_QUEUE_NAMES } from './job-queue.config';
import { ValidationTask } from '../database/entities/validation-task.entity';

export const jobQueueClientProviders = [
  JobQueueService,
  CodingResetQueueService,
  CodingResultsQueueService,
  AnalysisQueueService,
  DataExportQueueService,
  ExportJobCancellation,
  WorkspaceJobService,
  workspaceJobQueuesProvider
];

@Module({
  imports: [
    TypeOrmModule.forFeature([ValidationTask]),
    BullModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: createJobQueueOptions
    }),
    BullModule.registerQueue(...JOB_QUEUE_NAMES.map(name => ({ name })))
  ],
  providers: jobQueueClientProviders,
  exports: [BullModule, JobQueueService, WorkspaceJobService]
})
export class JobQueueClientModule { }
