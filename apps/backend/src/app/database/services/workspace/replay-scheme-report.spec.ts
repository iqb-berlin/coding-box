import AdmZip from 'adm-zip';
import {
  addArchiveReport, archiveReport, isWorkspaceEntry, schemeReport
} from './replay-scheme-report';

it('binds even an empty report to the exact ZIP path and scheme bytes', () => {
  const zip = new AdmZip();
  const path = 'Resources/unit.vocs';
  const data = Buffer.from('{}');
  const report = schemeReport('{}', []);
  addArchiveReport(zip, path, data, report);
  expect(archiveReport(zip, path, data)).toEqual([]);
  expect(archiveReport(zip, 'Other/unit.vocs', data)).toBeUndefined();
  expect(archiveReport(zip, path, Buffer.from('{ }'))).toBeUndefined();
  expect(zip.getEntries().filter(isWorkspaceEntry)).toEqual([]);
  zip.updateFile(zip.getEntries()[0], Buffer.from('invalid'));
  expect(archiveReport(zip, path, data)).toBeUndefined();
});
