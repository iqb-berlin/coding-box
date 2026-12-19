import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { HttpModule } from '@nestjs/axios';
import { JwtService } from '@nestjs/jwt';
import { TestFileReferencesService } from '../database/services/validation/test-file-references.service';
import { CodingSchemeValidationService } from '../database/services/validation/coding-scheme-validation.service';
import { TestcenterInstancesModule } from '../testcenter/testcenter-instances.module';
import { WorkspaceFileQueryService } from '../database/services/workspace/workspace-file-query.service';
import { WorkspaceFileFreshnessService } from '../database/services/workspace/workspace-file-freshness.service';
import { WorkspaceFileCacheService } from '../database/services/workspace/workspace-file-cache.service';
import { WorkspaceFileMutationService } from '../database/services/workspace/workspace-file-mutation.service';
import { WorkspaceTestcenterFileImportService } from '../database/services/workspace/workspace-testcenter-file-import.service';
import { WorkspaceXmlFileUploadService } from '../database/services/workspace/workspace-xml-file-upload.service';
import { WorkspaceResourceFileUploadService } from '../database/services/workspace/workspace-resource-file-upload.service';
import { WorkspaceFileUploadService } from '../database/services/workspace/workspace-file-upload.service';
import { WorkspaceFileUploadProcessService } from '../database/services/workspace/workspace-file-upload-process.service';
import { WorkspaceTestTakersValidationService } from '../database/services/workspace/workspace-test-takers-validation.service';
import { TestResultsAnomaliesService } from '../database/services/test-results/test-results-anomalies.service';
import { TestResultsCacheService } from '../database/services/test-results/test-results-cache.service';
import { TestResultsQueryService } from '../database/services/test-results/test-results-query.service';
import { TestResultsFrequenciesService } from '../database/services/test-results/test-results-frequencies.service';
import { TestResultsFilterOptionsService } from '../database/services/test-results/test-results-filter-options.service';
import { TestResultsResponsesService } from '../database/services/test-results/test-results-responses.service';
import { TestResultsReplayService } from '../database/services/test-results/test-results-replay.service';
import { TestResultsDeletionQueryService } from '../database/services/test-results/test-results-deletion-query.service';
import { TestResultsMutationService } from '../database/services/test-results/test-results-mutation.service';
import { TestResultsSearchService } from '../database/services/test-results/test-results-search.service';
import { TestResultsExportService } from '../database/services/test-results/test-results-export.service';
import { WorkspaceDataModule } from './workspace-data.module';
import { WorkspaceDeletionService } from '../database/services/workspace/workspace-deletion.service';

import Workspace from '../database/entities/workspace.entity';
import WorkspaceAdmin from '../database/entities/workspace-admin.entity';
import FileUpload from '../database/entities/file_upload.entity';
import WorkspaceUser from '../database/entities/workspace_user.entity';
import ResourcePackage from '../database/entities/resource-package.entity';
import Logs from '../database/entities/logs.entity';
import Persons from '../database/entities/persons.entity';
import { BookletLog } from '../database/entities/bookletLog.entity';
import { Unit } from '../database/entities/unit.entity';
import { Booklet } from '../database/entities/booklet.entity';
import { BookletInfo } from '../database/entities/bookletInfo.entity';
import { UnitLog } from '../database/entities/unitLog.entity';
import { UnitLastState } from '../database/entities/unitLastState.entity';
import { ChunkEntity } from '../database/entities/chunk.entity';
import { ResponseEntity } from '../database/entities/response.entity';
import { Session } from '../database/entities/session.entity';
import { UnitTag } from '../database/entities/unitTag.entity';
import { UnitNote } from '../database/entities/unitNote.entity';
import { JournalEntry } from '../database/entities/journal-entry.entity';
import { Job } from '../database/entities/job.entity';
import { VariableAnalysisJob } from '../database/entities/variable-analysis-job.entity';
import { ValidationTask } from '../database/entities/validation-task.entity';
import { Setting } from '../database/entities/setting.entity';
import { ReplayStatistics } from '../database/entities/replay-statistics.entity';
import { VariableBundle } from '../database/entities/variable-bundle.entity';
import User from '../database/entities/user.entity';
import { CodingJob } from '../database/entities/coding-job.entity';
import { CodingJobUnit } from '../database/entities/coding-job-unit.entity';
import { CodingJobVariable } from '../database/entities/coding-job-variable.entity';
import { JobDefinition } from '../database/entities/job-definition.entity';
import { DoubleCodingReviewDecision } from '../database/entities/double-coding-review-decision.entity';
import {
  WorkspaceCoreService, WorkspaceFilesService, WorkspaceXmlSchemaValidationService, WorkspaceFileStorageService, WorkspaceFileParsingService, WorkspaceCodingService, WorkspaceUsersService, ResourcePackageService, UnitInfoService, UnitTagService, UnitNoteService, BookletInfoService
} from '../database/services/workspace';
import {
  WorkspaceTestResultsService, TestcenterService, UploadResultsService, PersonService, PersonQueryService, PersonValidationService, PersonDataProcessingService, PersonPersistenceService, VariableAnalysisService, VariableAnalysisReplayService, ReplayStatisticsService
} from '../database/services/test-results';
import {
  WorkspaceResponseValidationService,
  WorkspaceTestFilesValidationService,
  ExportValidationResultsService,
  ValidationTaskService
} from '../database/services/validation';
import { CodingListExportService } from '../database/services/coding/coding-list-export.service';
import { CodingExportOrchestratorService } from '../database/services/coding/coding-export-orchestrator.service';
import { DoubleCodingReviewDecisionService } from '../database/services/coding/double-coding-review-decision.service';
import { DoubleCodingReviewQueryService } from '../database/services/coding/double-coding-review-query.service';
import { CohensKappaStatisticsService } from '../database/services/coding/cohens-kappa-statistics.service';
import { CohensKappaExportService } from '../database/services/coding/cohens-kappa-export.service';

import { CodingReplayService } from '../database/services/coding/coding-replay.service';
import { CodingVersionService } from '../database/services/coding/coding-version.service';
import { CodingResetPreviewService } from '../database/services/coding/coding-reset-preview.service';
import { CodingJobOperationsService } from '../database/services/coding/coding-job-operations.service';
import { CodebookGenerationService } from '../database/services/coding/codebook-generation.service';
import { CodingResponseQueryService } from '../database/services/coding/coding-response-query.service';
import { ExportArtifactService } from '../database/services/coding/export-artifact.service';
import {
  JobService,
  BullJobManagementService
} from '../database/services/jobs';

import { JobQueueClientModule } from '../job-queue/job-queue-client.module';

import { CacheClientModule } from '../cache/cache-client.module';

import { CodingModule } from '../coding/coding.module';

@Module({
  imports: [
    TestcenterInstancesModule,
    WorkspaceDataModule,
    TypeOrmModule.forFeature([
      Workspace,
      WorkspaceAdmin,
      FileUpload,
      Logs,
      ResponseEntity,
      WorkspaceUser,
      ResourcePackage,
      Persons,
      Booklet,
      BookletInfo,
      Unit,
      ChunkEntity,
      BookletLog,
      UnitLog,
      UnitLastState,
      Session,
      UnitTag,
      UnitNote,
      JournalEntry,
      Job,
      VariableAnalysisJob,
      ValidationTask,
      Setting,
      ReplayStatistics,
      VariableBundle,
      User,
      CodingJob,
      CodingJobUnit,
      CodingJobVariable,
      JobDefinition,
      DoubleCodingReviewDecision
    ]),
    HttpModule,
    JobQueueClientModule,
    CacheClientModule,
    CodingModule
  ],
  providers: [
    TestResultsAnomaliesService,
    TestResultsCacheService,
    TestResultsQueryService,
    TestResultsFrequenciesService,
    TestResultsFilterOptionsService,
    TestResultsResponsesService,
    TestResultsReplayService,
    TestResultsDeletionQueryService,
    TestResultsMutationService,
    TestResultsSearchService,
    TestResultsExportService,
    WorkspaceDeletionService,
    WorkspaceCoreService,
    WorkspaceFilesService,
    WorkspaceFileQueryService,
    WorkspaceFileFreshnessService,
    WorkspaceFileCacheService,
    WorkspaceFileMutationService,
    WorkspaceTestcenterFileImportService,
    WorkspaceXmlFileUploadService,
    WorkspaceResourceFileUploadService,
    WorkspaceFileUploadService,
    WorkspaceFileUploadProcessService,
    WorkspaceTestTakersValidationService,

    WorkspaceXmlSchemaValidationService,
    WorkspaceFileStorageService,
    WorkspaceFileParsingService,
    WorkspaceResponseValidationService,
    CodingSchemeValidationService,
    TestFileReferencesService,
    WorkspaceTestFilesValidationService,
    WorkspaceTestResultsService,
    WorkspaceUsersService,
    WorkspaceCodingService,
    TestcenterService,
    UploadResultsService,
    PersonService,
    PersonQueryService,
    PersonValidationService,
    PersonDataProcessingService,
    PersonPersistenceService,
    JwtService,
    UnitTagService,
    UnitNoteService,
    ResourcePackageService,
    VariableAnalysisService,
    JobService,
    ValidationTaskService,
    ReplayStatisticsService,
    VariableAnalysisReplayService,
    ExportValidationResultsService,
    BullJobManagementService,
    CodingListExportService,
    CodingExportOrchestratorService,
    DoubleCodingReviewDecisionService,
    DoubleCodingReviewQueryService,
    CohensKappaStatisticsService,
    CohensKappaExportService,
    CodingReplayService,
    CodingVersionService,
    CodingResetPreviewService,
    CodingJobOperationsService,
    CodebookGenerationService,
    CodingResponseQueryService,
    ExportArtifactService,
    UnitInfoService,
    BookletInfoService
  ],
  exports: [
    WorkspaceDataModule,
    CodingModule,
    WorkspaceCoreService,
    WorkspaceFilesService,
    WorkspaceFileUploadProcessService,
    WorkspaceTestResultsService,
    WorkspaceUsersService,
    WorkspaceCodingService,
    TestcenterService,
    UploadResultsService,
    ResourcePackageService,
    PersonService,
    PersonQueryService,
    PersonValidationService,
    PersonDataProcessingService,
    PersonPersistenceService,
    UnitTagService,
    UnitNoteService,
    VariableAnalysisService,
    JobService,
    ValidationTaskService,
    ReplayStatisticsService,
    VariableAnalysisReplayService,
    ExportValidationResultsService,
    BullJobManagementService,
    CodingListExportService,
    CodingExportOrchestratorService,
    DoubleCodingReviewDecisionService,
    DoubleCodingReviewQueryService,
    CohensKappaStatisticsService,
    CohensKappaExportService,
    CodingReplayService,
    CodingVersionService,
    CodingResetPreviewService,
    CodingJobOperationsService,
    CodebookGenerationService,
    CodingResponseQueryService,
    ExportArtifactService,
    UnitInfoService,
    BookletInfoService
  ]
})
export class WorkspaceModule { }
