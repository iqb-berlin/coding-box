import * as cheerio from 'cheerio';
import FileUpload from '../../entities/file_upload.entity';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { WorkspaceSettingsDto } from '../../../../../../../api-dto/workspaces/workspace-settings-dto';
import type {
  SchemaValidationResult, ValidationContext, FileStatus, DataValidation, ValidationData, UnitRefs, TestletDto
} from './test-file-validation.types';
import { resourceExists, playerRefExists } from './test-file-resources';

export function validateTestTakerFiles(
  workspaceExclusionService: WorkspaceExclusionService,
  testTaker: FileUpload, xmlDocument: cheerio.CheerioAPI, context: ValidationContext
): ValidationData | null {
  const {
    bookletMap, unitMap, resourceIds, resourceIdsArray, xmlSchemaResults, codingSchemeResults, exclusions
  } = context;
  const bookletTags = xmlDocument('Booklet');

  if (bookletTags.length === 0) return null;

  const uniqueBooklets = new Set<string>();
  bookletTags.each((_, booklet) => {
    const bId = cheerio.load(booklet).text().trim().toUpperCase();
    if (bId) uniqueBooklets.add(bId);
  });

  const { booklets, unitToBookletsMap, missingUnitsPerBooklet } = collectBooklets(
    workspaceExclusionService, uniqueBooklets, bookletMap, unitMap, xmlSchemaResults, exclusions
  );
  const unitsWithRefs = new Map<string, UnitRefs>();
  const missingUnits: string[] = [];
  const unitFiles: FileStatus[] = [];
  const unitsWithoutPlayer: string[] = [];
  for (const [unitId, parents] of unitToBookletsMap) {
    const refs = unitMap.get(unitId);
    const ignored = workspaceExclusionService.isExcluded({ unitId }, exclusions);
    const status: FileStatus = {
      filename: unitId, exists: !!refs, ignored, parents: Array.from(parents)
    };
    addSchemaStatus(status, xmlSchemaResults.get(`Unit:${unitId}`));
    unitFiles.push(status);
    if (ignored) continue;
    if (!refs) {
      missingUnits.push(unitId);
      continue;
    }
    if (!refs.hasPlayer) unitsWithoutPlayer.push(unitId);
    unitsWithRefs.set(unitId, refs);
  }

  const testTakerId = (testTaker.file_id || testTaker.filename || '').toUpperCase();
  const schema = xmlSchemaResults.get(`${testTaker.file_type}:${testTakerId}`);
  const resource = (filename: string): FileStatus => ({ filename, exists: resourceExists(filename, resourceIds) });
  const player = (filename: string): FileStatus => ({
    filename,
    exists: resourceExists(filename, resourceIds) ||
      playerRefExists(filename, resourceIdsArray)
  });
  return {
    testTaker: testTaker.file_id,
    testTakerSchemaValid: schema?.schemaValid,
    testTakerSchemaErrors: schema && !schema.schemaValid ? schema.errors : undefined,
    booklets,
    units: {
      complete: booklets.complete && missingUnits.length === 0,
      missing: missingUnits,
      missingUnitsPerBooklet,
      unitsWithoutPlayer,
      files: unitFiles
    },
    schemes: validateUnitRefs(unitsWithRefs, refs => refs.codingSchemeRefs, filename => {
      const status = resource(filename);
      addSchemaStatus(status, codingSchemeResults.get(filename.toUpperCase()));
      return status;
    }),
    schemer: validateUnitRefs(unitsWithRefs, refs => refs.schemerRefs, filename => {
      const status = player(filename);
      if (!status.exists && filename.startsWith('IQB-SCHEMER-1.1') &&
          resourceIdsArray.some(id => id.toUpperCase().startsWith('IQB-SCHEMER-'))) {
        status.exists = true;
        status.schemaValid = false;
        status.schemaErrors = ['IQB-SCHEMER-1.1 ist veraltet. Es wird die neueste verfügbare Schemer-Version verwendet.'];
      }
      return status;
    }),
    definitions: validateUnitRefs(unitsWithRefs, refs => refs.definitionRefs, resource),
    player: validateUnitRefs(unitsWithRefs, refs => refs.playerRefs, player),
    metadata: validateUnitRefs(unitsWithRefs, refs => refs.metadataRefs, resource)
  };
}

function addSchemaStatus(status: FileStatus, schema?: SchemaValidationResult): void {
  if (!schema) return;
  status.schemaValid = schema.schemaValid;
  if (schema.warnings?.length) status.schemaWarnings = schema.warnings;
  if (!schema.schemaValid) status.schemaErrors = schema.errors;
}

/** Use the same resolution for the overall list and each affected unit. */
function validateUnitRefs(
  units: Map<string, UnitRefs>,
  select: (refs: UnitRefs) => string[],
  resolve: (filename: string) => FileStatus
): DataValidation {
  const statuses = new Map<string, FileStatus>();
  const missingRefsPerUnit: { unit: string; missingRefs: string[] }[] = [];
  for (const [unit, refs] of units) {
    const missingRefs: string[] = [];
    for (const filename of select(refs)) {
      const status = statuses.get(filename) ?? resolve(filename);
      statuses.set(filename, status);
      if (!status.exists) missingRefs.push(filename);
    }
    if (missingRefs.length) missingRefsPerUnit.push({ unit, missingRefs });
  }
  const files = Array.from(statuses.values());
  const missing = files.filter(file => !file.exists).map(file => file.filename);
  return {
    complete: missing.length === 0, missing, missingRefsPerUnit, files
  };
}

function collectBooklets(
  workspaceExclusionService: WorkspaceExclusionService,
  uniqueBooklets: Set<string>,
  bookletMap: Map<string, { unitIds: string[]; testlets: TestletDto[] }>,
  unitMap: Map<string, UnitRefs>,
  xmlSchemaResults: Map<string, SchemaValidationResult>,
  exclusions: WorkspaceSettingsDto
) {
  const missingBooklets: string[] = [];
  const bookletFiles: FileStatus[] = [];
  const allTestlets: TestletDto[] = [];
  const unitToBookletsMap = new Map<string, Set<string>>();
  const missingUnitsPerBooklet: {
    booklet: string;
    missingUnits: string[];
  }[] = [];

  for (const bookletId of uniqueBooklets) {
    const exists = bookletMap.has(bookletId);
    const isBookletIgnored = workspaceExclusionService.isExcluded(
      { bookletId },
      exclusions
    );
    const schemaKey = `Booklet:${bookletId}`;
    const schemaInfo = xmlSchemaResults.get(schemaKey);
    const bookletStatus: FileStatus = { filename: bookletId, exists };
    if (isBookletIgnored) {
      bookletStatus.ignored = true;
    }
    addSchemaStatus(bookletStatus, schemaInfo);
    bookletFiles.push(bookletStatus);
    if (isBookletIgnored) {
      continue;
    }
    if (!exists) {
      missingBooklets.push(bookletId);
    } else {
      const data = bookletMap.get(bookletId);
      const units = data?.unitIds || [];
      (data?.testlets || []).forEach(t => {
        if (
          !allTestlets.some(
            existing => existing.bookletId === t.bookletId && existing.id === t.id
          )
        ) {
          allTestlets.push(t);
        }
      });

      units.forEach(u => {
        const booklets = unitToBookletsMap.get(u) || new Set<string>();
        booklets.add(bookletId);
        unitToBookletsMap.set(u, booklets);
      });

      const missingUnitsInBooklet = units.filter(u => !unitMap.has(u));
      if (missingUnitsInBooklet.length > 0) {
        missingUnitsPerBooklet.push({
          booklet: bookletId,
          missingUnits: missingUnitsInBooklet
        });
      }
    }
  }
  return {
    booklets: {
      complete: missingBooklets.length === 0,
      missing: missingBooklets,
      files: bookletFiles,
      testlets: allTestlets
    },
    unitToBookletsMap,
    missingUnitsPerBooklet
  };
}

export function createEmptyValidationData(): ValidationData[] {
  return [
    {
      testTaker: '',
      booklets: {
        complete: false,
        missing: [],
        files: []
      },
      units: {
        complete: false,
        missing: [],
        missingUnitsPerBooklet: [],
        unitsWithoutPlayer: [],
        files: []
      },
      schemes: { complete: false, missing: [], files: [] },
      schemer: { complete: false, missing: [], files: [] },
      definitions: { complete: false, missing: [], files: [] },
      player: { complete: false, missing: [], files: [] },
      metadata: { complete: false, missing: [], files: [] }
    }
  ];
}
