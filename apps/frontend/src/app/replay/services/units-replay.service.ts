import { Injectable, inject } from '@angular/core';
import {
  Observable,
  map,
  catchError,
  of,
  switchMap
} from 'rxjs';
import type {
  ReplayCodingBundleContextDto, ReplayCodingBundleVariableContextDto, ReplayCodingBundleVariableStatus
} from '../../../../../../api-dto/coding/replay-coding-session.dto';
import { FileService } from '../../shared/services/file/file.service';

export interface ReviewCodeSelection {
  code: number;
  coderNames: string[];
}

export type BundleVariableStatus = ReplayCodingBundleVariableStatus;
export type BundleVariableContext = ReplayCodingBundleVariableContextDto;
export type BundleContext = ReplayCodingBundleContextDto;

export interface UnitsReplayUnit {
  id: number;
  responseId?: number;
  name: string;
  alias: string | null;
  bookletId: number;
  isReplayable?: boolean;
  skipReason?: string;
  testPerson?: string;
  variableId?: string;
  variableAnchor?: string;
  variablePage?: string;
  variableBundleId?: number | null;
  bundleContext?: BundleContext | null;
  reviewCodeSelections?: ReviewCodeSelection[];
}

export interface UnitsReplay {
  id: number;
  name: string;
  units: UnitsReplayUnit[];
  currentUnitIndex: number;
  skippedUnits?: number;
  totalBookletUnits?: number;
}

@Injectable({
  providedIn: 'root'
})
export class UnitsReplayService {
  private fileService = inject(FileService);
  getUnitsFromFileUpload(
    workspaceId: number,
    bookletFileId: string,
    testPerson?: string
  ): Observable<UnitsReplay | null> {
    return this.fileService.getUnit(workspaceId, bookletFileId).pipe(
      switchMap(bookletFiles => {
        if (!bookletFiles || bookletFiles.length === 0) {
          return of(null);
        }

        const bookletFile = bookletFiles[0];
        const bookletId = 0;
        let bookletName = bookletFileId;

        try {
          if (bookletFile.file_id) {
            bookletName = bookletFile.file_id;
          }
        } catch (error) {
          // Error occurred while extracting basic booklet information
        }

        return this.fileService.getBookletUnits(
          workspaceId,
          bookletFileId,
          undefined,
          {
            testPerson,
            includeReplayStatus: !!testPerson
          }
        ).pipe(
          map(units => {
            if (!units || units.length === 0) {
              // No units found in the specified booklet
              return null;
            }

            const replayableUnits = units.filter(unit => unit.isReplayable !== false);

            if (replayableUnits.length === 0) {
              return null;
            }

            const unitsReplay: UnitsReplay = {
              id: bookletId,
              name: bookletName,
              units: replayableUnits.map(unit => ({
                id: unit.id,
                name: unit.name,
                alias: unit.alias,
                bookletId: unit.bookletId || bookletId,
                isReplayable: unit.isReplayable,
                skipReason: unit.skipReason
              })),
              currentUnitIndex: 0,
              skippedUnits: units.length - replayableUnits.length,
              totalBookletUnits: units.length
            };

            return unitsReplay;
          })
        );
      }),
      catchError(() => of(null))
    );
  }
}
