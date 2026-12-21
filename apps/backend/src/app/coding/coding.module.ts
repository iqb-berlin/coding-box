import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CodingExportModule } from './coding-export.module';
import { CodingListModule } from './coding-list.module';
import { CodingCompletenessService } from '../database/services/coding/coding-completeness.service';
import { ManualCodingCasesService } from '../database/services/coding/manual-coding-cases.service';
import { CodingFreshnessModule } from './coding-freshness.module';
import { CoderTrainingDisplayService } from '../database/services/coding/coder-training-display.service';
import { CoderTrainingSamplingService } from '../database/services/coding/coder-training-sampling.service';
import { CoderTrainingSelectionService } from '../database/services/coding/coder-training-selection.service';
import { CoderTrainingMutationService } from '../database/services/coding/coder-training-mutation.service';
import { CoderTrainingComparisonService } from '../database/services/coding/coder-training-comparison.service';
import { CoderTrainingComparisonQueryService } from '../database/services/coding/coder-training-comparison-query.service';
import { CoderTrainingKappaService } from '../database/services/coding/coder-training-kappa.service';
import { CoderTrainingDiscussionService } from '../database/services/coding/coder-training-discussion.service';
import { CoderTrainingQueryService } from '../database/services/coding/coder-training-query.service';
import { CoderTrainingFreshnessService } from '../database/services/coding/coder-training-freshness.service';
import { CodingProgressService } from '../database/services/coding/coding-progress.service';
import { CodingJobAccessService } from '../database/services/coding/coding-job-access.service';
import { CodingJobAggregationService } from '../database/services/coding/coding-job-aggregation.service';
import { CodingJobDistributionService } from '../database/services/coding/coding-job-distribution.service';
import { CodingJobMutationService } from '../database/services/coding/coding-job-mutation.service';
import { CodingJobProgressService } from '../database/services/coding/coding-job-progress.service';
import { CodingJobQueryService } from '../database/services/coding/coding-job-query.service';
import { CodingJobReplayService } from '../database/services/coding/coding-job-replay.service';
import { CodingJobResponsesService } from '../database/services/coding/coding-job-responses.service';
import { CodingJobSchemeService } from '../database/services/coding/coding-job-scheme.service';
import { CodingJobStatusService } from '../database/services/coding/coding-job-status.service';
import { CodingJob } from '../database/entities/coding-job.entity';
import { CodingJobCoder } from '../database/entities/coding-job-coder.entity';
import { CodingJobVariable } from '../database/entities/coding-job-variable.entity';
import { CodingJobVariableBundle } from '../database/entities/coding-job-variable-bundle.entity';
import { CodingJobUnit } from '../database/entities/coding-job-unit.entity';
import { JobDefinition } from '../database/entities/job-definition.entity';
import { CoderTraining } from '../database/entities/coder-training.entity';
import { CoderTrainingVariable } from '../database/entities/coder-training-variable.entity';
import { CoderTrainingBundle } from '../database/entities/coder-training-bundle.entity';
import { CoderTrainingCoder } from '../database/entities/coder-training-coder.entity';
import { CoderTrainingDiscussionResult } from '../database/entities/coder-training-discussion-result.entity';
import { MissingsProfile } from '../database/entities/missings-profile.entity';
import { VariableBundle } from '../database/entities/variable-bundle.entity';
import { ResponseEntity } from '../database/entities/response.entity';
import FileUpload from '../database/entities/file_upload.entity';
import { Setting } from '../database/entities/setting.entity';
import User from '../database/entities/user.entity';
import Persons from '../database/entities/persons.entity';
import { Unit } from '../database/entities/unit.entity';
import { Booklet } from '../database/entities/booklet.entity';
import { ChunkEntity } from '../database/entities/chunk.entity';
import { CodingAggregationPeerService } from '../database/services/coding/coding-aggregation-peer.service';

import { CodingJobService } from '../database/services/coding/coding-job.service';
import { CodingStatisticsService } from '../database/services/coding/coding-statistics.service';
import { CodingResultsService } from '../database/services/coding/coding-results.service';
import { EmptyResponseSelectionService } from '../database/services/coding/empty-response-selection.service';
import { CodingProcessService } from '../database/services/coding/coding-process.service';
import { AutocoderBatchDataService } from '../database/services/coding/autocoder-batch-data.service';
import { AutocoderAdapterService } from '../database/services/coding/autocoder-adapter.service';
import { AutocoderDerivedService } from '../database/services/coding/autocoder-derived.service';
import { AutocoderSchemeService } from '../database/services/coding/autocoder-scheme.service';
import { AutocoderResponseService } from '../database/services/coding/autocoder-response.service';

import { CoderTrainingService } from '../database/services/coding/coder-training.service';
import { CoderTrainingResultsApplyService } from '../database/services/coding/coder-training-results-apply.service';
import { ExternalCodingImportService } from '../database/services/coding/external-coding-import.service';
import { CodingValidationService } from '../database/services/coding/coding-validation.service';
import { CodingAnalysisService } from '../database/services/coding/coding-analysis.service';
import { AutoCodingRunGuardService } from '../database/services/coding/auto-coding-run-guard.service';
import { CodingReadinessService } from '../database/services/coding/coding-readiness.service';
import { CodingItemMatrixExportService } from '../database/services/coding/coding-item-matrix-export.service';
import { ItemDatasetMetadataService } from '../database/services/coding/item-dataset-metadata.service';
import { CodingPsychometricExportService } from '../database/services/coding/coding-psychometric-export.service';
import { PsychometricMetadataResolver } from '../database/services/coding/psychometric-metadata-resolver.service';
import { PsychometricResponseReader } from '../database/services/coding/psychometric-response-reader.service';
import { PsychometricAnalysisEngine } from '../database/services/coding/psychometric-analysis-engine';
import { PsychometricExportWriter } from '../database/services/coding/psychometric-export-writer.service';
import { CODING_PROCESS_CACHE_INVALIDATOR } from '../database/services/coding/coding-process-cache-invalidator.token';
import { CODING_READINESS_CACHE_INVALIDATOR } from '../database/services/coding/coding-readiness-cache-invalidator.token';
import { JobDefinitionService } from '../database/services/jobs';

import { JobQueueClientModule } from '../job-queue/job-queue-client.module';

import { CacheClientModule } from '../cache/cache-client.module';

import { WorkspaceDataModule } from '../workspace/workspace-data.module';
import { ResponseManagementService } from '../database/services/test-results/response-management.service';
import { UserModule } from '../user/user.module';

@Module({
  imports: [
    CodingExportModule,
    CodingListModule,
    TypeOrmModule.forFeature([
      CodingJob,
      CodingJobCoder,
      CodingJobVariable,
      CodingJobVariableBundle,
      CodingJobUnit,
      JobDefinition,
      CoderTraining,
      CoderTrainingVariable,
      CoderTrainingBundle,
      CoderTrainingCoder,
      CoderTrainingDiscussionResult,
      MissingsProfile,
      VariableBundle,
      ResponseEntity,
      User,
      FileUpload,
      Setting,
      Persons,
      Unit,
      Booklet,
      ChunkEntity
    ]),
    JobQueueClientModule,
    CacheClientModule,
    WorkspaceDataModule,
    CodingFreshnessModule,
    UserModule
  ],
  providers: [
    CoderTrainingDisplayService,
    CoderTrainingSamplingService,
    CoderTrainingSelectionService,
    CoderTrainingMutationService,
    CoderTrainingComparisonService,
    CoderTrainingComparisonQueryService,
    CoderTrainingKappaService,
    CoderTrainingDiscussionService,
    CoderTrainingQueryService,
    CoderTrainingFreshnessService,
    CodingProgressService,
    ResponseManagementService,
    CodingJobAccessService,
    CodingJobAggregationService,
    CodingJobDistributionService,
    CodingJobMutationService,
    CodingJobProgressService,
    CodingJobQueryService,
    CodingJobReplayService,
    CodingJobResponsesService,
    CodingJobSchemeService,
    CodingJobStatusService,
    CodingAggregationPeerService,
    CodingJobService,
    JobDefinitionService,
    CodingStatisticsService,
    CoderTrainingService,
    CoderTrainingResultsApplyService,
    ExternalCodingImportService,
    EmptyResponseSelectionService,
    CodingResultsService,
    AutocoderBatchDataService,
    AutocoderAdapterService,
    AutocoderDerivedService,
    AutocoderSchemeService,
    AutocoderResponseService,
    CodingProcessService,
    CodingCompletenessService,
    ManualCodingCasesService,
    CodingValidationService,
    CodingAnalysisService,
    AutoCodingRunGuardService,
    CodingReadinessService,
    ItemDatasetMetadataService,
    CodingItemMatrixExportService,
    PsychometricMetadataResolver,
    PsychometricResponseReader,
    PsychometricAnalysisEngine,
    PsychometricExportWriter,
    CodingPsychometricExportService,
    {
      provide: CODING_PROCESS_CACHE_INVALIDATOR,
      useExisting: CodingProcessService
    },
    {
      provide: CODING_READINESS_CACHE_INVALIDATOR,
      useExisting: CodingReadinessService
    }
  ],
  exports: [
    CodingExportModule,
    CodingListModule,
    CodingFreshnessModule,
    CodingProgressService,
    WorkspaceDataModule,
    ResponseManagementService,
    CodingAggregationPeerService,
    CodingJobService,
    JobDefinitionService,
    CodingStatisticsService,
    CoderTrainingService,
    CoderTrainingResultsApplyService,
    ExternalCodingImportService,
    EmptyResponseSelectionService,
    CodingResultsService,
    CodingProcessService,
    CodingValidationService,
    CodingAnalysisService,
    AutoCodingRunGuardService,
    CodingReadinessService,
    ItemDatasetMetadataService,
    CodingItemMatrixExportService,
    PsychometricMetadataResolver,
    CodingPsychometricExportService,
    CODING_PROCESS_CACHE_INVALIDATOR,
    CODING_READINESS_CACHE_INVALIDATOR
  ]
})
export class CodingModule {}
