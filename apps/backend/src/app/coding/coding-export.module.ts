import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { WorkspaceDataModule } from '../workspace/workspace-data.module';
import { CodingListModule } from './coding-list.module';
import { ResponseEntity } from '../database/entities/response.entity';
import { CodingJobUnit } from '../database/entities/coding-job-unit.entity';
import { CoderTrainingDiscussionResult } from '../database/entities/coder-training-discussion-result.entity';
import User from '../database/entities/user.entity';
import { CodingJob } from '../database/entities/coding-job.entity';
import { CodingExportQueryService } from '../database/services/coding/coding-export-query.service';
import { CodingExportFormattingService } from '../database/services/coding/coding-export-formatting.service';
import { CodingExportReplayService } from '../database/services/coding/coding-export-replay.service';
import { CodingExportDownloadService } from '../database/services/coding/coding-export-download.service';
import { CodingAggregatedExportService } from '../database/services/coding/coding-aggregated-export.service';
import { CodingAggregatedRowsExportService } from '../database/services/coding/coding-aggregated-rows-export.service';
import { CodingAggregatedColumnsExportService } from '../database/services/coding/coding-aggregated-columns-export.service';
import { CodingCoderExportService } from '../database/services/coding/coding-coder-export.service';
import { CodingVariableExportService } from '../database/services/coding/coding-variable-export.service';
import { CodingCompactExportService } from '../database/services/coding/coding-compact-export.service';
import { CodingDetailedExportService } from '../database/services/coding/coding-detailed-export.service';
import { CodingTimingReportExportService } from '../database/services/coding/coding-timing-report-export.service';
import { CodingExportService } from '../database/services/coding/coding-export.service';

@Module({
  imports: [
    WorkspaceDataModule,
    CodingListModule,
    TypeOrmModule.forFeature([
      ResponseEntity, CodingJobUnit, CoderTrainingDiscussionResult, User, CodingJob
    ])
  ],
  providers: [
    CodingExportQueryService,
    CodingExportFormattingService,
    CodingExportReplayService,
    CodingExportDownloadService,
    CodingAggregatedExportService,
    CodingAggregatedRowsExportService,
    CodingAggregatedColumnsExportService,
    CodingCoderExportService,
    CodingVariableExportService,
    CodingCompactExportService,
    CodingDetailedExportService,
    CodingTimingReportExportService,
    CodingExportService
  ],
  exports: [CodingExportService]
})
export class CodingExportModule {}
