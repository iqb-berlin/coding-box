import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { HttpModule } from '@nestjs/axios';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminTestcenterInstancesController } from '../testcenter/testcenter-instances.controller';
import { TestcenterInstancesController } from '../testcenter/testcenter-discovery.controller';
import { TestcenterInstancesModule } from '../../testcenter/testcenter-instances.module';
import { DatabaseModule } from '../../database/database.module';
import { UserModule } from '../../user/user.module';
import { WorkspaceModule } from '../../workspace/workspace.module';
import { AuthModule } from '../../auth/auth.module';
import { CodingModule } from '../../coding/coding.module';
import { JobQueueModule } from '../../job-queue/job-queue.module';
import { VariableBundleModule } from '../variable-bundle/variable-bundle.module';
import { UsersController } from '../users/users.controller';
import { LogoService } from '../logo/logo.service';
import { LogoUploadInterceptor } from '../logo/logo-upload.interceptor';
import { LogoController } from '../logo/logo.controller';
import { UnitTagsController } from '../unit-tags/unit-tags.controller';
import { UnitNotesController } from '../unit-notes/unit-notes.controller';
import { ResourcePackageController } from '../resource-packages/resource-package.controller';
import { VariableAnalysisController } from '../variable-analysis/variable-analysis.controller';
import { JobsController } from '../jobs/jobs.controller';
import { ReplayStatisticsController } from '../replay-statistics/replay-statistics.controller';
import { VariableBundleController } from '../variable-bundle/variable-bundle.controller';
import { CodingJobsController } from '../coding-jobs/coding-jobs.controller';
import { DatabaseAdminController } from '../database/database-admin.controller';
import { getDatabaseExportProviders } from '../database/database-export-providers';
import { Setting } from '../../database/entities/setting.entity';
import FileUpload from '../../database/entities/file_upload.entity';
import { ContentPoolSettingsController } from '../content-pool/content-pool-settings.controller';
import { ContentPoolModule } from '../content-pool/content-pool.module';
import { LegalNoticeController } from '../legal-notice/legal-notice.controller';
import { LegalNoticeService } from '../legal-notice/legal-notice.service';
import { SystemNotification } from '../../database/entities/system-notification.entity';
import { PublicSystemNotificationController } from '../system-notifications/system-notification.controller';
import { AdminSystemNotificationController } from '../system-notifications/admin-system-notification.controller';
import { SystemNotificationService } from '../system-notifications/system-notification.service';

@Module({
  imports: [
    TestcenterInstancesModule,
    DatabaseModule,
    ContentPoolModule,
    UserModule,
    WorkspaceModule,
    AuthModule,
    CodingModule,
    HttpModule,
    TypeOrmModule.forFeature([Setting, FileUpload, SystemNotification]),
    BullModule.registerQueue({
      name: 'database-export'
    }),
    VariableBundleModule,
    JobQueueModule
  ],
  controllers: [
    AdminTestcenterInstancesController,
    TestcenterInstancesController,
    UsersController,
    LogoController,
    UnitTagsController,
    UnitNotesController,
    ResourcePackageController,
    VariableAnalysisController,
    JobsController,
    ReplayStatisticsController,
    VariableBundleController,
    CodingJobsController,
    DatabaseAdminController,
    ContentPoolSettingsController,
    LegalNoticeController,
    PublicSystemNotificationController,
    AdminSystemNotificationController
  ],
  providers: [
    LogoService,
    LogoUploadInterceptor,
    ...getDatabaseExportProviders(),
    LegalNoticeService,
    SystemNotificationService
  ]
})
export class CoreAdminModule { }
