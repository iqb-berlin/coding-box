import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { WorkspaceDataModule } from './workspace-data.module';
import { CodingModule } from '../coding/coding.module';
import { CacheClientModule } from '../cache/cache-client.module';
import Persons from '../database/entities/persons.entity';
import { Unit } from '../database/entities/unit.entity';
import { Booklet } from '../database/entities/booklet.entity';
import { ResponseEntity } from '../database/entities/response.entity';
import { BookletInfo } from '../database/entities/bookletInfo.entity';
import { BookletLog } from '../database/entities/bookletLog.entity';
import { Session } from '../database/entities/session.entity';
import { UnitLog } from '../database/entities/unitLog.entity';
import { ChunkEntity } from '../database/entities/chunk.entity';
import { UnitTag } from '../database/entities/unitTag.entity';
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
import { TestResultsNameSearchService } from '../database/services/test-results/test-results-name-search.service';
import { WorkspaceTestResultsService } from '../database/services/test-results/workspace-test-results.service';
import { UnitTagService } from '../database/services/workspace/unit-tag.service';

@Module({
  imports: [
    WorkspaceDataModule,
    CodingModule,
    CacheClientModule,
    TypeOrmModule.forFeature([
      Persons, Unit, Booklet, ResponseEntity, BookletInfo, BookletLog,
      Session, UnitLog, ChunkEntity, UnitTag
    ])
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
    TestResultsNameSearchService,
    WorkspaceTestResultsService,
    UnitTagService
  ],
  exports: [WorkspaceTestResultsService, UnitTagService]
})
export class WorkspaceTestResultsModule {}
