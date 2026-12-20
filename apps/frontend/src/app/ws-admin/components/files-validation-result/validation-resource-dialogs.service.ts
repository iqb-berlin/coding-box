import { DestroyRef, Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MetadataResolver } from '@iqb/metadata-resolver';
import {
  EMPTY, Observable, catchError, finalize, firstValueFrom, from, map, switchMap, takeUntil, tap
} from 'rxjs';
import { SchemeEditorDialogComponent } from '../../../coding/components/scheme-editor-dialog/scheme-editor-dialog.component';
import { ContentDialogComponent } from '../../../shared/dialogs/content-dialog/content-dialog.component';
import { MetadataDialogComponent } from '../../../shared/dialogs/metadata-dialog/metadata-dialog.component';
import { FileService } from '../../../shared/services/file/file.service';
import { base64ToUtf8 } from '../../../shared/utils/common-utils';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import { BookletInfoDialogComponent } from '../booklet-info-dialog/booklet-info-dialog.component';
import { UnitDefinitionPlayerDialogComponent } from '../unit-definition-player-dialog/unit-definition-player-dialog.component';
import { UnitInfoDialogComponent } from '../unit-info-dialog/unit-info-dialog.component';

interface TestletActions {
  isTestletIgnored: (id: string) => boolean;
  toggleTestletIgnore: (id: string) => void;
}

interface MetadataProfiles {
  profiles?: { profileId: string }[];
  items?: { profiles?: { profileId: string }[] }[];
}

const infoSize = {
  width: 'min(96vw, 1400px)', maxWidth: '96vw', height: '92vh', maxHeight: '92vh'
};

@Injectable()
export class ValidationResourceDialogsService {
  private readonly dialog = inject(MatDialog);
  private readonly parent = inject(MatDialogRef);
  private readonly files = inject(FileService);
  private readonly snack = inject(MatSnackBar);
  private readonly translate = injectUiTranslator();
  private readonly destroyRef = inject(DestroyRef);

  private error(key: string, params?: Record<string, string>) {
    this.snack.open(this.translate(key, params), this.translate('ws-admin.export-options.item-dataset-diagnostics-severity-error'), { duration: 3000 });
    return EMPTY;
  }

  private load<T>(request: Observable<T>, loadingKey: string, errorKey: string): Observable<T> {
    const loading = this.snack.open(this.translate(loadingKey), '', { duration: 3000 });
    return request.pipe(
      takeUntil(this.parent.beforeClosed()),
      takeUntilDestroyed(this.destroyRef),
      catchError(() => this.error(errorKey)),
      finalize(() => loading.dismiss())
    );
  }

  booklet(workspaceId: number, bookletId: string, actions: TestletActions): void {
    this.load(
      this.files.getBookletInfo(workspaceId, bookletId),
      'test-results-table.loading-booklet',
      'test-results-table.booklet-error'
    ).subscribe(bookletInfo => this.dialog.open(BookletInfoDialogComponent, {
      ...infoSize, data: { bookletInfo, bookletId, ...actions }
    }));
  }

  unit(workspaceId: number, unitId: string): void {
    this.load(
      this.files.getUnitInfo(workspaceId, unitId),
      'test-results-table.loading-unit',
      'test-results-table.unit-error'
    ).subscribe(unitInfo => this.dialog.open(UnitInfoDialogComponent, {
      ...infoSize, data: { unitInfo, unitId }
    }));
  }

  scheme(workspaceId: number, id: string): void {
    const request = this.files.getCodingSchemeFile(workspaceId, id).pipe(
      map(file => (file ? { filename: file.filename || id, content: base64ToUtf8(file.base64Data) } : null))
    );
    this.load(request, 'ui-text.files-validation.loading-resource', 'ui-text.files-validation.resource-load-failed')
      .subscribe(file => {
        if (!file) {
          this.error('ui-text.files-validation.resource-missing');
          return;
        }
        this.dialog.open(SchemeEditorDialogComponent, {
          width: '100vw',
          height: '90vh',
          data: {
            workspaceId, fileId: file.filename, fileName: file.filename, content: file.content
          }
        });
      });
  }

  definition(workspaceId: number, ref: string): void {
    this.dialog.open(UnitDefinitionPlayerDialogComponent, {
      width: '1200px',
      height: '80vh',
      data: { workspaceId, unitId: ref.toUpperCase().replace(/\.VOUD$/, '') }
    });
  }

  xml(workspaceId: number, testTakerId: string): void {
    this.files.getTestTakerContentXml(workspaceId, testTakerId)
      .pipe(takeUntil(this.parent.beforeClosed()), takeUntilDestroyed(this.destroyRef))
      .subscribe(content => {
        if (content) {
          this.dialog.open(ContentDialogComponent, {
            width: '80%',
            data: {
              title: this.translate('ui-text.files-validation.test-taker-xml-title', { testTakerId }),
              content,
              isXml: true
            }
          });
        } else {
          this.snack.open(this.translate('ui-text.files-validation.test-taker-xml-missing', { testTakerId }),
            this.translate('deferred-view.close'),
            { duration: 3000 });
        }
      });
  }

  private profiles(metadataValues: MetadataProfiles) {
    const unit = metadataValues.profiles?.[0];
    if (!unit) {
      this.snack.open(this.translate('ui-text.item-list-dialog.no-profiles'), this.translate('deferred-view.close'), { duration: 5000 });
      return EMPTY;
    }
    const resolver = new MetadataResolver();
    const item = metadataValues.items?.[0]?.profiles?.[0];
    return from(resolver.loadProfileWithVocabularies(unit.profileId)).pipe(
      switchMap(({ profile }) => from(item ? resolver.loadProfileWithVocabularies(item.profileId) : Promise.resolve(null)).pipe(
        map(resolved => ({
          profileData: profile, itemProfileData: resolved?.profile ?? null, metadataValues, resolver
        }))
      ))
    );
  }

  async metadata(workspaceId: number, filename: string): Promise<void> {
    const request = this.files.getFilesList(workspaceId, 1, 20, 'Resource', undefined, filename).pipe(
      switchMap(({ data }) => {
        const match = data.find(file => file.filename === filename) ??
          data.find(file => file.filename.toLowerCase() === filename.toLowerCase());
        return match ? this.files.downloadFile(workspaceId, match.id) :
          this.error('ui-text.files-validation.file-not-found', { filename });
      }),
      switchMap(file => (file ?
        this.profiles(JSON.parse(base64ToUtf8(file.base64Data)) as MetadataProfiles) :
        this.error('ui-text.files-validation.file-load-failed')))
    );

    await firstValueFrom(
      this.load(request, 'ui-text.item-list-dialog.loading-metadata', 'ui-text.item-list-dialog.metadata-open-failed')
        .pipe(tap(result => this.dialog.open(MetadataDialogComponent, {
          width: '1200px',
          maxWidth: '95vw',
          maxHeight: '95vh',
          data: {
            title: filename, ...result, language: 'de', mode: 'readonly'
          }
        }))),
      { defaultValue: undefined }
    );
  }
}
