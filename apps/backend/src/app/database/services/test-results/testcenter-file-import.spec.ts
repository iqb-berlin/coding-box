import { planTestcenterFiles, TestcenterFile, TestcenterFileResults } from './testcenter-file-import';

describe('Testcenter file import', () => {
  function file(name: string): TestcenterFile {
    return {
      name,
      id: name,
      type: 'Resource',
      size: 1,
      modificationTime: 0,
      data: '',
      report: [],
      info: { label: name, description: '' }
    };
  }
  const options = {
    player: 'true',
    units: 'true',
    definitions: 'true',
    metadata: 'true',
    codings: 'true',
    testTakers: 'true',
    booklets: 'true',
    responses: 'false',
    logs: 'false'
  };
  const files = {
    Resource: ['a.voud', 'b.voud', 'c.vocs', 'd.html', 'e.vomd', 'f.txt'].map(file),
    Unit: [file('unit')],
    Testtakers: [file('people')],
    Booklet: [file('booklet')]
  };

  it('plans selected types in import order and ignores unselected types and unrelated resources', () => {
    const { groups } = planTestcenterFiles(files, { ...options, units: 'false' }, ['']);
    expect(groups.flatMap(group => group.files.map(item => item.name))).toEqual([
      'a.voud', 'b.voud', 'd.html', 'c.vocs', 'booklet', 'people', 'e.vomd'
    ]);
  });

  it('keeps the original counts while retrying only selected IDs', () => {
    const { counts, groups } = planTestcenterFiles(files, options, ['b.voud', 'b.voud', 'missing', 'unit']);
    expect(counts).toMatchObject({ filesDefinitions: 2, filesUnits: 1, filesPlayer: 1 });
    expect(groups.flatMap(group => group.files.map(item => item.id))).toEqual(['b.voud', 'unit']);
  });

  it('accounts for count-only responses and keeps conflicts distinct from failed uploads', () => {
    const results = new TestcenterFileResults();
    expect(results.add(file('ok'), { total: 1, uploaded: 1, failed: 0 })).toEqual({ uploaded: 1, failed: 0 });
    expect(results.add(file('error'), { total: 1, uploaded: 0, failed: 1 })).toEqual({ uploaded: 0, failed: 1 });
    const conflicts = [{ fileId: 'old', filename: 'old' }];
    results.add(file('old'), {
      total: 1, uploaded: 0, failed: 0, conflicts
    });
    expect(results.summary()).toMatchObject({
      total: 3,
      uploaded: 1,
      failed: 1,
      conflicts,
      uploadedFiles: [{ filename: 'ok' }],
      failedFiles: [{ filename: 'error' }]
    });
  });
});
