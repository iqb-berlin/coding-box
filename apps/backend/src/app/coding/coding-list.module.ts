import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { WorkspaceDataModule } from '../workspace/workspace-data.module';
import { CacheClientModule } from '../cache/cache-client.module';
import FileUpload from '../database/entities/file_upload.entity';
import { ResponseEntity } from '../database/entities/response.entity';
import { Setting } from '../database/entities/setting.entity';
import { MissingsProfile } from '../database/entities/missings-profile.entity';
import { CodingJob } from '../database/entities/coding-job.entity';
import { JobDefinition } from '../database/entities/job-definition.entity';
import { CodingFileCacheService } from '../database/services/coding/coding-file-cache.service';
import { CodingResponseFilterService } from '../database/services/coding/coding-response-filter.service';
import { CodingItemBuilderService } from '../database/services/coding/coding-item-builder.service';
import { CodingListQueryService } from '../database/services/coding/coding-list-query.service';
import { CodingListStreamService } from '../database/services/coding/coding-list-stream.service';
import { CodingListService } from '../database/services/coding/coding-list.service';
import { CodingReplayAnchorService } from '../database/services/coding/coding-replay-anchor.service';
import { MissingsProfilesService } from '../database/services/coding/missings-profiles.service';

@Module({
  imports: [
    WorkspaceDataModule,
    CacheClientModule,
    TypeOrmModule.forFeature([
      FileUpload, ResponseEntity, Setting, MissingsProfile, CodingJob, JobDefinition
    ])
  ],
  providers: [
    CodingFileCacheService,
    CodingResponseFilterService,
    CodingItemBuilderService,
    CodingListQueryService,
    CodingListStreamService,
    CodingListService,
    CodingReplayAnchorService,
    MissingsProfilesService
  ],
  exports: [CodingListService, CodingFileCacheService, CodingReplayAnchorService, MissingsProfilesService]
})
export class CodingListModule {}
