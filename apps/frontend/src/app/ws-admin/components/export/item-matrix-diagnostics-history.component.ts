import {
  ChangeDetectionStrategy, Component, DestroyRef, inject, signal, viewChild
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatExpansionModule, MatExpansionPanel } from '@angular/material/expansion';
import { MatPaginatorModule } from '@angular/material/paginator';
import { TranslateModule } from '@ngx-translate/core';
import type { ItemMatrixDiagnosticsArchiveEntryDto } from '../../../../../../../api-dto/coding/export-request.dto';
import { AppService } from '../../../core/services/app.service';
import { ExportJobService } from '../../../shared/services/file/export-job.service';
import { ItemMatrixDiagnosticsDialogComponent } from '../../../components/export-toast/item-matrix-diagnostics-dialog.component';

@Component({
  selector: 'coding-box-item-matrix-diagnostics-history',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, MatButtonModule, MatExpansionModule, MatPaginatorModule, TranslateModule],
  templateUrl: './item-matrix-diagnostics-history.component.html',
  styleUrl: './item-matrix-diagnostics-history.component.scss'
})
export class ItemMatrixDiagnosticsHistoryComponent {
  private readonly app = inject(AppService);
  private readonly backend = inject(ExportJobService);
  private readonly dialog = inject(MatDialog);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly entries = signal<ItemMatrixDiagnosticsArchiveEntryDto[]>([]);
  protected readonly loading = signal(false);
  protected readonly failed = signal(false);
  protected readonly loaded = signal(false);
  protected readonly pageIndex = signal(0);
  protected readonly pageSize = 10;
  private readonly panel = viewChild(MatExpansionPanel);
  private workspaceGeneration = 0;

  constructor() {
    this.app.selectedWorkspaceId$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.workspaceGeneration += 1;
      this.panel()?.close();
      this.entries.set([]);
      this.loading.set(false);
      this.loaded.set(false);
      this.failed.set(false);
      this.pageIndex.set(0);
    });
  }

  protected loadIfNeeded(): void {
    if (!this.loaded()) this.refresh();
  }

  protected refresh(): void {
    const workspaceId = this.app.selectedWorkspaceId;
    if (!workspaceId || this.loading()) return;
    const generation = this.workspaceGeneration;
    this.loading.set(true);
    this.failed.set(false);
    this.backend.listArchivedItemMatrixDiagnostics(workspaceId)
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: entries => {
          if (generation !== this.workspaceGeneration) return;
          this.entries.set(entries);
          const lastPage = Math.max(0, Math.ceil(entries.length / this.pageSize) - 1);
          this.pageIndex.update(page => Math.min(page, lastPage));
          this.loaded.set(true);
          this.loading.set(false);
        },
        error: () => {
          if (generation !== this.workspaceGeneration) return;
          this.failed.set(true);
          this.loading.set(false);
        }
      });
  }

  protected open(entry: ItemMatrixDiagnosticsArchiveEntryDto): void {
    const workspaceId = this.app.selectedWorkspaceId;
    const generation = this.workspaceGeneration;
    this.backend.getArchivedItemMatrixDiagnostics(workspaceId, entry.archiveId)
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: diagnostics => {
          if (generation !== this.workspaceGeneration) return;
          this.dialog.open(ItemMatrixDiagnosticsDialogComponent, {
            data: {
              ...diagnostics,
              downloadFullCsv: () => {
                if (generation === this.workspaceGeneration) this.download(entry);
              }
            },
            maxWidth: '95vw',
            width: '1000px'
          });
        },
        error: () => {
          if (generation === this.workspaceGeneration) this.failed.set(true);
        }
      });
  }

  protected download(entry: ItemMatrixDiagnosticsArchiveEntryDto): void {
    const workspaceId = this.app.selectedWorkspaceId;
    const generation = this.workspaceGeneration;
    this.backend.downloadArchivedItemMatrixDiagnostics(workspaceId, entry.archiveId)
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: blob => {
          if (generation !== this.workspaceGeneration) return;
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = `Itemdatensatz-Diagnose-${entry.archiveId}.csv`;
          document.body.appendChild(link);
          link.click();
          link.remove();
          URL.revokeObjectURL(url);
        },
        error: () => {
          if (generation === this.workspaceGeneration) this.failed.set(true);
        }
      });
  }
}
