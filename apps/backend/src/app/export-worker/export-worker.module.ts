import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnvironment } from '../config/environment.validation';
import { DatabaseModule } from '../database/database.module';
import { CacheClientModule } from '../cache/cache-client.module';
import { JobQueueClientModule } from '../job-queue/job-queue-client.module';
import { CodingModule } from '../coding/coding.module';
import { WorkspaceModule } from '../workspace/workspace.module';
import { ExportJobFileWriter } from '../job-queue/processors/export-job-file-writer';
import { ExportJobProcessor } from '../job-queue/processors/export-job.processor';
import { RuntimeConfigModule } from '../config/runtime-config.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env.dev',
      cache: true,
      validate: validateEnvironment
    }),
    RuntimeConfigModule,
    DatabaseModule,
    CacheClientModule,
    JobQueueClientModule,
    CodingModule,
    WorkspaceModule
  ],
  providers: [ExportJobFileWriter, ExportJobProcessor]
})
export class ExportWorkerModule { }
