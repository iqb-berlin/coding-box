import {
  Injectable, Logger, OnModuleDestroy, OnModuleInit
} from '@nestjs/common';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { JobQueueService } from '../../job-queue/job-queue.service';
import { getErrorMessage } from '../../utils/error.util';
import { removeExpiredWorkspaceDatabase } from './database-export-retention';

@Injectable()
export class DatabaseExportCleanupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseExportCleanupService.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(private readonly queues: JobQueueService) {}

  async onModuleInit(): Promise<void> {
    await this.cleanup();
    this.timer = setInterval(() => this.cleanup(), 5 * 60 * 1000);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }

  private cleanup(): Promise<void> {
    this.running ??= this.removeExpiredFiles().finally(() => { this.running = undefined; });
    return this.running;
  }

  private async removeExpiredFiles(): Promise<void> {
    const directory = join(process.cwd(), 'temp');
    try {
      const entries = await readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const file = join(directory, entry.name);
        try {
          await removeExpiredWorkspaceDatabase(file, this.queues);
        } catch (error) {
          this.logCleanupError(file, error);
        }
      }
    } catch (error) {
      this.logCleanupError(directory, error);
    }
  }

  private logCleanupError(path: string, error: unknown): void {
    // The directory may not exist yet, or another replica may have removed the file.
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      this.logger.warn(`Failed to clean up SQLite exports at ${path}: ${getErrorMessage(error)}`);
    }
  }
}
