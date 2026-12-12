import { requestBodySchemas } from './request-contracts';
import { parseExportRequest, ExportRequestValidationError } from './coding/export-request.dto';
import { ItemDatasetResponseKey, ItemDatasetSelectionKey } from './coding/item-dataset-key';
import { getVisibleManualInstructionText, hasManualInstruction } from './coding/manual-instruction';
import { MissingsProfilesDto } from './coding/missings-profiles.dto';
import { readTestResultsUploadProgress } from './files/test-results-upload-progress.dto';

describe('shared contracts', () => {
  it('retains the schema and parsed selection for all supported export variants', () => {
    expect(requestBodySchemas.BackgroundExportRequest).toBeDefined();
    for (const request of [
      {
        exportType: 'results-by-version', format: 'excel', version: 'v3', missingsProfileId: 1
      },
      { exportType: 'item-matrix', items: [{ unitId: 'A', itemId: 'B' }], missingsProfileId: 1 },
      { exportType: 'psychometrics', domain: { mode: 'workspace' } },
      {
        exportType: 'psychometrics',
        domain: {
          mode: 'vomd-field', scope: 'ITEM', profileId: 'x', entryId: 'y'
        }
      },
      { exportType: 'detailed' }
    ]) expect(parseExportRequest(request)).toBe(request);
  });

  it.each([
    null, {}, { exportType: 'psychometrics', maxCategoryCount: 101 }, { exportType: 'psychometrics', domain: {} },
    { exportType: 'psychometrics', partWholeCorrection: '' }, { exportType: 'psychometrics', version: 'v4' },
    { exportType: 'item-matrix', missingsProfileId: 0 }, { exportType: 'item-matrix', missingsProfileId: 1, items: [{}] },
    { exportType: 'results-by-version', format: 'json' }, { exportType: 'results-by-version', missingsProfileId: 1, includeGeoGebraFiles: true }
  ])('rejects invalid export options %j', request => {
    expect(() => parseExportRequest(request)).toThrow(ExportRequestValidationError);
  });

  it('round-trips normalized item and response keys', () => {
    const selection = ItemDatasetSelectionKey.from(' u.xml ', ' i ');
    expect(ItemDatasetSelectionKey.parse(String(selection))?.itemId).toBe('i');
    expect(ItemDatasetResponseKey.parse(String(ItemDatasetResponseKey.from('U', 'i')))?.variableId).toBe('i');
    expect(selection.unitId).toBe('U');
    expect(ItemDatasetSelectionKey.parse('U')).toBeNull();
    expect(ItemDatasetResponseKey.parse('U')).toBeNull();
  });

  it('recognizes visible instructions including image and formula only content', () => {
    expect(getVisibleManualInstructionText('<p>&lt;A&gt; &amp; &#66;&#x43;</p>')).toBe('<A> & BC');
    expect(hasManualInstruction({ manualInstruction: '<img src="diagram.png">' })).toBe(true);
    expect(hasManualInstruction({ manualInstruction: '<img src="data:image/png;base64,QQ==">' })).toBe(true);
    expect(hasManualInstruction({ manualInstruction: '<span class="iqb-math-formula" data-latex="x"></span>' })).toBe(true);
    expect(hasManualInstruction({ manualInstruction: '<template><img src="img.png"></template>' })).toBe(false);
    expect(hasManualInstruction({ manualInstruction: '<!-- empty -->' })).toBe(false);
  });

  it('handles old and malformed missing profiles and upload progress', () => {
    const profile = new MissingsProfilesDto();
    profile.setMissings([]);
    expect(profile.parseMissings()).toEqual([]);
    profile.setMissings('{');
    expect(profile.parseMissings()).toEqual([]);
    expect(readTestResultsUploadProgress(42)).toEqual({ progress: 42 });
    expect(readTestResultsUploadProgress(null)).toEqual({ progress: 0 });
    expect(readTestResultsUploadProgress({ progress: 18, phase: 'reading' })).toEqual({ progress: 18, phase: 'reading' });
  });
});
