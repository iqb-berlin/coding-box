import * as ExcelJS from 'exceljs';
import { createAnalysisFixture, createJob } from './variable-analysis-test.factory';

describe('VariableAnalysisService exports and schema visibility', () => {
  it.each(['direct', 'chunked'])('keeps multiple-response empty rows in %s pages and both exports', async storage => {
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
    const variableCombos = [
      {
        unitId: 1,
        unitName: 'UNIT',
        variableId: 'MULTI',
        totalCount: 3,
        validCount: 2,
        invalidCount: 1,
        emptyCount: 1,
        distinctValueCount: 3
      },
      {
        unitId: 1,
        unitName: 'UNIT',
        variableId: 'ONLY_EMPTY',
        totalCount: 2,
        validCount: 0,
        invalidCount: 2,
        emptyCount: 2,
        distinctValueCount: 1
      }
    ];
    const frequencies = {
      '1:MULTI': [
        {
          value: 'B', count: 2, validOccurrenceCount: 2, percentage: 200 / 3
        },
        {
          value: 'A', count: 1, validOccurrenceCount: 1, percentage: 100 / 3
        },
        {
          value: '', count: 1, validOccurrenceCount: 0, percentage: 100 / 3
        }
      ],
      '1:ONLY_EMPTY': [{
        value: '', count: 2, validOccurrenceCount: 0, percentage: 100
      }]
    };
    const result = { variableCombos, frequencies, total: 2 };
    const manifest = {
      storage: 'chunked', workspaceId: 1, total: 2, variableComboChunks: 1, frequencyChunks: 1
    };
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob());
    cacheService.get.mockImplementation((key: string) => {
      if (key.endsWith(':variable-combos:0')) return Promise.resolve(variableCombos);
      if (key.endsWith(':frequencies:0')) return Promise.resolve(Object.entries(frequencies));
      return Promise.resolve(storage === 'chunked' ? manifest : result);
    });

    const page = await service.getAnalysisResultsPage('job-1', 1, {
      search: 'MULTI', pageSize: 1, sortBy: 'value', sortDirection: 'asc'
    });
    expect(page.rows).toEqual([expect.objectContaining({
      value: '',
      count: 1,
      validOccurrenceCount: 0,
      totalCount: 3,
      validCount: 2,
      emptyCount: 1,
      percentageValid: 0,
      hiddenValueCount: 0
    })]);
    expect(page.rows![0].isSchemaOnly).not.toBe(true);
    const filtered = await service.getAnalysisResultsPage('job-1', 1, { onlyEmpty: true });
    expect(filtered.rows?.filter(row => row.value === '')).toEqual(expect.arrayContaining([
      expect.objectContaining({ variableId: 'MULTI', count: 1 }),
      expect.objectContaining({
        variableId: 'ONLY_EMPTY', count: 2, percentageTotal: 100, percentageValid: null
      })
    ]));

    const csv = await service.exportAnalysisResultsAsCsv('job-1', 1);
    const [headers, ...rows] = csv.split(/\r?\n/).map(line => line.split(';'));
    const emptyRows = rows.filter(row => row[headers.indexOf('Wert ist leer')] === 'ja');
    expect(emptyRows.map(row => [
      row[headers.indexOf('Variablen-ID')], row[headers.indexOf('Anzahl Antworten')],
      row[headers.indexOf('Anzahl gültiger Antworten')], row[headers.indexOf('Anteil gültig (%)')]
    ])).toEqual([['MULTI', '1', '0', '0'], ['ONLY_EMPTY', '2', '0', '']]);

    const bytes = await service.exportAnalysisResultsAsXlsx('job-1', 1);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const sheet = workbook.getWorksheet('Antwortwerte')!;
    const xlsxHeaders = sheet.getRow(1).values as string[];
    const xlsxEmptyRows = sheet.getRows(2, 4)!.filter(row => row.getCell(xlsxHeaders.indexOf('Wert ist leer')).value === 'ja');
    expect(xlsxEmptyRows.map(row => row.getCell(xlsxHeaders.indexOf('Anzahl Antworten')).value)).toEqual([1, 2]);
    expect(xlsxEmptyRows.map(row => row.getCell(xlsxHeaders.indexOf('Anzahl gültiger Antworten')).value)).toEqual([0, 0]);
  });

  it.each(['direct', 'chunked'])('preserves animal answer counts, scores and schema origin in %s results and exports', async storage => {
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
    const result = {
      variableCombos: [{
        unitId: 1,
        unitName: 'UNIT',
        variableId: 'VAR',
        totalCount: 3,
        validCount: 3,
        emptyCount: 0,
        distinctValueCount: 2
      }],
      frequencies: {
        '1:VAR': [
          {
            variableId: 'VAR', value: 'Hai', count: 2, validOccurrenceCount: 2, percentage: 200 / 3, score: 1, code: 1, schemaOrder: 0, isFromSchema: true, schemaMatch: 'rule'
          },
          {
            variableId: 'VAR', value: 'Elefant', count: 1, validOccurrenceCount: 1, percentage: 100 / 3, score: 0, code: 0, schemaOrder: 1, isFromSchema: true, schemaMatch: 'fallback'
          },
          {
            variableId: 'VAR', value: 'Zebra', count: 0, validOccurrenceCount: 0, percentage: 0, score: 0, code: 0, schemaOrder: 2, isFromSchema: true, schemaMatch: 'rule', isSchemaOnly: true, isSchemaSupplemental: true
          }
        ]
      },
      total: 1
    };
    const manifest = {
      storage: 'chunked', workspaceId: 1, total: 1, variableComboChunks: 1, frequencyChunks: 1
    };
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob());
    cacheService.get.mockImplementation((key: string) => {
      if (key.endsWith(':variable-combos:0')) return Promise.resolve(result.variableCombos);
      if (key.endsWith(':frequencies:0')) return Promise.resolve(Object.entries(result.frequencies));
      return Promise.resolve(storage === 'chunked' ? manifest : result);
    });

    const page = await service.getAnalysisResultsPage('job-1', 1);
    expect(page.rows?.map(row => row.value)).toEqual(['Hai', 'Elefant']);
    expect(page.rows?.find(row => row.value === 'Elefant')).toMatchObject({
      count: 1, validOccurrenceCount: 1, score: 0, code: 0, isFromSchema: true, schemaMatch: 'fallback'
    });
    expect(page.frequencies['1:VAR'].map(row => row.schemaMatch)).toEqual(['rule', 'fallback']);
    const withMissing = await service.getAnalysisResultsPage('job-1', 1, { includeSchemaCodes: true });
    expect(withMissing.rows?.find(row => row.value === 'Zebra')).toMatchObject({
      count: 0, score: 0, code: 0, isFromSchema: true, schemaMatch: 'rule'
    });
    const csv = await service.exportAnalysisResultsAsCsv('job-1', 1);
    expect(csv).not.toContain('Zebra');
    expect(csv).toContain('Elefant');
    const [header, ...csvRows] = csv.split(/\r?\n/).map(line => line.split(';'));
    const elephant = csvRows.find(row => row[header.indexOf('Antwortwert/Kategorie oder Code')] === 'Elefant')!;
    expect(elephant[header.indexOf('Score')]).toBe('0');
    expect(elephant[header.indexOf('Code')]).toBe('0');
    expect(elephant[header.indexOf('Zuordnung aus Kodierschema')]).toBe('ja');
    expect(csvRows.map(row => row[header.indexOf('Art der Schema-Zuordnung')])).toEqual(['Schema-Regel', 'Restkategorie']);
    const buffer = await service.exportAnalysisResultsAsXlsx('job-1', 1, { includeSchemaCodes: true });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet('Antwortwerte');
    const headers = sheet!.getRow(1).values as string[];
    const zebra = sheet!.getRows(2, 3)!.find(row => row.getCell(headers.indexOf('Antwortwert/Kategorie oder Code')).value === 'Zebra')!;
    expect(zebra.getCell(headers.indexOf('Anzahl Antworten')).value).toBe(0);
    expect(zebra.getCell(headers.indexOf('Score')).value).toBe(0);
    expect(zebra.getCell(headers.indexOf('Zuordnung aus Kodierschema')).value).toBe('ja');
    expect(zebra.getCell(headers.indexOf('Code')).value).toBe(0);
    expect(sheet!.getRows(2, 3)!.map(row => row.getCell(headers.indexOf('Art der Schema-Zuordnung')).value))
      .toEqual(['Schema-Regel', 'Restkategorie', 'Schema-Regel']);
  });

  it.each([true, false])('shows the same filtered counts on screen and in CSV with includeSchemaCodes=%s', async includeSchemaCodes => {
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
    const combo = {
      unitId: 1, unitName: 'TARGET', variableId: 'v', distinctValueCount: 1, totalCount: 4
    };
    const counted = {
      variableId: 'v', value: 'A', count: 4, percentage: 100
    };
    const supplemental = {
      ...counted, value: 'B', count: 0, percentage: 0, isSchemaOnly: true, isSchemaSupplemental: true
    };
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob());
    cacheService.get.mockImplementation(async (key: string) => {
      if (key.endsWith(':variable-combos:0')) return [{ ...combo, unitId: 2, unitName: 'OTHER' }];
      if (key.endsWith(':variable-combos:1')) return [combo];
      if (key.endsWith(':frequencies:0')) return [['2:v', [{ ...counted, value: 'C' }]]];
      if (key.endsWith(':frequencies:1')) return [['1:v', [counted, supplemental]]];
      return {
        storage: 'chunked', workspaceId: 1, total: 2, variableComboChunks: 2, frequencyChunks: 2
      };
    });

    const filter = { search: 'TARGET', includeSchemaCodes };
    const page = await service.getAnalysisResultsPage('job-1', 1, filter);
    const csv = await service.exportAnalysisResultsAsCsv('job-1', 1, filter);
    const [headers, ...rows] = csv.trim().split(/\r?\n/).map(line => line.split(';'));
    const visible = page.rows?.map(row => [row.value, String(row.count)]);
    expect(visible).toEqual(includeSchemaCodes ? [['A', '4'], ['B', '0']] : [['A', '4']]);
    expect(rows.map(row => [
      row[headers.indexOf('Antwortwert/Kategorie oder Code')], row[headers.indexOf('Anzahl Antworten')]
    ])).toEqual(visible);
  });

  it('exports filtered chunked cached results as formula-safe CSV', async () => {
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(
      createJob({
        returnvalue: {
          cacheKey: 'variable-analysis:1:job-1',
          workspaceId: 1,
          total: 2,
          storage: 'chunked',
          variableComboChunks: 1,
          frequencyChunks: 1,
          storedAt: '2026-05-26T00:00:00.000Z'
        }
      })
    );
    cacheService.get
      .mockResolvedValueOnce({
        storage: 'chunked',
        workspaceId: 1,
        total: 2,
        variableComboChunks: 1,
        frequencyChunks: 1,
        storedAt: '2026-05-26T00:00:00.000Z'
      })
      .mockResolvedValueOnce([
        {
          unitId: 1,
          unitName: '=UNIT',
          variableId: '+VAR',
          totalCount: 10,
          emptyCount: 2,
          emptyPercentage: 20,
          distinctValueCount: 2,
          statusCounts: [
            { status: 3, count: 8, percentage: 80 },
            { status: 8, count: 2, percentage: 20 }
          ]
        },
        {
          unitId: 2,
          unitName: 'OTHER',
          variableId: 'VAR_FULL',
          totalCount: 5,
          emptyCount: 0,
          emptyPercentage: 0,
          distinctValueCount: 1,
          statusCounts: []
        }
      ])
      .mockResolvedValueOnce([
        [
          '1:+VAR',
          [
            {
              unitId: 1,
              unitName: '=UNIT',
              variableId: '+VAR',
              value: '@value',
              count: 8,
              percentage: 80,
              position: 2,
              pointBiserial: 0.42,
              codePbc: 0.5,
              categoryPbc: 0.25
            },
            {
              unitId: 1,
              unitName: '=UNIT',
              variableId: '+VAR',
              value: '',
              count: 2,
              percentage: 20
            }
          ]
        ],
        [
          '2:VAR_FULL',
          [
            {
              unitId: 2,
              unitName: 'OTHER',
              variableId: 'VAR_FULL',
              value: 'x',
              count: 5,
              percentage: 100
            }
          ]
        ]
      ]);

    const csv = await service.exportAnalysisResultsAsCsv('job-1', 1, {
      search: '=UNIT',
      onlyEmpty: true
    });

    expect(csv).toContain('Unit-ID;Unit-Name;Variablen-ID');
    const [headerLine, ...rows] = csv.split(/\r?\n/);
    const headers = headerLine.split(';');
    expect(headers).not.toContain('Punktbiseriale Korrelation');
    expect(headers).not.toContain('Code-PBC');
    expect(headers).not.toContain('Kategorie-PBC');
    const values = rows.find(line => line.includes('@value'))!.split(';');
    expect(values).toHaveLength(headers.length);
    expect(values[headers.indexOf('Antwortposition')]).toBe('2');
    expect(csv).toContain(";'=UNIT;'+VAR;Antwortwerte;");
    expect(csv).toContain(";'@value;");
    expect(csv).toContain('VALUE_CHANGED: 8 (80%)');
    expect(csv).toContain('CODING_INCOMPLETE: 2 (20%)');
    expect(csv).not.toContain('OTHER');
  });

  it('exports variables without visible frequency rows as zero-count rows', async () => {
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
    const manifest = {
      storage: 'chunked',
      workspaceId: 1,
      total: 1,
      variableComboChunks: 1,
      frequencyChunks: 1,
      storedAt: '2026-05-26T00:00:00.000Z'
    };
    const variableCombos = [
      {
        unitId: 1,
        unitName: 'UNIT',
        variableId: 'MISSING',
        totalCount: 0,
        emptyCount: 0,
        emptyPercentage: 0,
        distinctValueCount: 0,
        statusCounts: []
      }
    ];
    const frequencyChunks = [
      [
        '1:MISSING',
        [
          {
            unitId: 1,
            unitName: 'UNIT',
            variableId: 'MISSING',
            value: 'Z',
            label: 'Zed',
            schemaOrder: 0,
            isSchemaOnly: true,
            isSchemaSupplemental: true,
            count: 0,
            percentage: 0
          }
        ]
      ]
    ];
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(
      createJob({
        returnvalue: manifest
      })
    );
    cacheService.get
      .mockResolvedValueOnce(manifest)
      .mockResolvedValueOnce(variableCombos)
      .mockResolvedValueOnce(frequencyChunks);

    const csv = await service.exportAnalysisResultsAsCsv('job-1', 1);
    const dataLine = csv.split(/\r?\n/).find(line => line.includes('MISSING'));

    expect(dataLine).toBeDefined();
    expect(dataLine).toContain('1;UNIT;MISSING;');
    const headers = csv.split(/\r?\n/)[0].split(';');
    const row = dataLine!.split(';');
    const fields = ['Wert ist leer', 'Anzahl Antworten', 'Anzahl gültiger Antworten', 'Anteil gesamt (%)', 'Anteil gültig (%)', 'Antworten gesamt', 'Antworten gültig', 'Fehlend/ungültig'];
    expect(fields.map(header => row[headers.indexOf(header)])).toEqual(['ja', '0', '0', '0', '', '0', '0', '0']);
  });

  it('exports direct cached results as XLSX with typed numeric columns', async () => {
    const { jobQueueService, service } = createAnalysisFixture();
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(
      createJob({
        data: { workspaceId: 1 },
        returnvalue: {
          variableCombos: [
            {
              unitId: 1,
              unitName: 'UNIT',
              variableId: 'VAR',
              totalCount: 10,
              validCount: 10,
              invalidCount: 0,
              emptyCount: 0,
              emptyPercentage: 0,
              distinctValueCount: 1,
              statusCounts: [{ status: 5, count: 10, percentage: 100 }]
            }
          ],
          frequencies: {
            '1:VAR': [
              {
                unitId: 1,
                unitName: 'UNIT',
                variableId: 'VAR',
                value: '=kept-as-text',
                count: 10,
                validOccurrenceCount: 10,
                percentage: 100,
                percentageTotal: 100,
                percentageValid: 100,
                position: 2,
                pointBiserial: -0.2,
                codePbc: 0.3,
                categoryPbc: 0.4
              }
            ]
          },
          total: 1
        }
      })
    );

    const xlsx = await service.exportAnalysisResultsAsXlsx('job-1', 1);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(xlsx as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const worksheet = workbook.getWorksheet('Antwortwerte');

    expect(worksheet).toBeDefined();
    expect(worksheet?.getRow(1).getCell(1).value).toBe('Unit-ID');
    expect(worksheet?.getRow(2).getCell(2).value).toBe('UNIT');
    const headers = worksheet!.getRow(1).values as string[];
    const cell = (header: string) => worksheet!.getRow(2).getCell(headers.indexOf(header));
    expect(cell('Antwortwert/Kategorie oder Code').value).toBe('=kept-as-text');
    expect(cell('Auswertung').value).toBe('Antwortwerte');
    expect(cell('Anzahl Antworten').value).toBe(10);
    expect(cell('Anzahl gültiger Antworten').value).toBe(10);
    expect(cell('Anteil gesamt (%)').value).toBe(100);
    expect(cell('Anteil gültig (%)').value).toBe(100);
    expect(cell('Antworten gesamt').value).toBe(10);
    expect(cell('Antworten gültig').value).toBe(10);
    expect(cell('Fehlend/ungültig').value).toBe(0);
    expect(headers).not.toContain('Punktbiseriale Korrelation');
    expect(headers).not.toContain('Code-PBC');
    expect(headers).not.toContain('Kategorie-PBC');
    expect(cell('Antwortposition').value).toBe(2);
    expect(worksheet?.getColumn(headers.indexOf('Anteil gesamt (%)')).numFmt).toBe('0.0');
    expect(worksheet?.getColumn(headers.indexOf('Anteil gültig (%)')).numFmt).toBe('0.0');
  });

  it('hides supplemental schema code rows by default and includes them on request', async () => {
    const { jobQueueService, service } = createAnalysisFixture();
    const result = {
      variableCombos: [
        {
          unitId: 1,
          unitName: 'UNIT',
          variableId: 'VAR',
          totalCount: 4,
          emptyCount: 0,
          emptyPercentage: 0,
          distinctValueCount: 3,
          statusCounts: []
        }
      ],
      frequencies: {
        '1:VAR': [
          {
            unitId: 1,
            unitName: 'UNIT',
            variableId: 'VAR',
            value: 'Z',
            count: 2,
            percentage: 50
          },
          {
            unitId: 1,
            unitName: 'UNIT',
            variableId: 'VAR',
            value: 'A',
            label: 'Alpha',
            schemaOrder: 0,
            count: 1,
            percentage: 25
          },
          {
            unitId: 1,
            unitName: 'UNIT',
            variableId: 'VAR',
            value: 'B',
            label: 'Beta',
            schemaOrder: 1,
            isSchemaOnly: true,
            isSchemaSupplemental: true,
            count: 0,
            percentage: 0
          }
        ]
      },
      total: 1
    };
    jobQueueService.getVariableAnalysisJob
      .mockResolvedValueOnce(createJob({
        data: { workspaceId: 1 },
        returnvalue: result
      }))
      .mockResolvedValueOnce(createJob({
        data: { workspaceId: 1 },
        returnvalue: result
      }));

    await expect(
      service.getAnalysisResultsPage('job-1', 1)
    ).resolves.toMatchObject({
      frequencies: {
        '1:VAR': [
          { value: 'A' },
          { value: 'Z' }
        ]
      }
    });

    await expect(
      service.getAnalysisResultsPage('job-1', 1, {
        includeSchemaCodes: true
      })
    ).resolves.toMatchObject({
      frequencies: {
        '1:VAR': [
          { value: 'A' },
          { value: 'B' },
          { value: 'Z' }
        ]
      }
    });
  });

  it('keeps regular and intended-incomplete zero codes separate in CSV and XLSX', async () => {
    const { jobQueueService, service } = createAnalysisFixture();
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob({
      data: { workspaceId: 1 },
      returnvalue: {
        total: 1,
        variableCombos: [{
          unitId: 1,
          unitName: 'UNIT',
          variableId: 'VAR',
          analysisMode: 'codes',
          codingVersion: 'v1',
          totalCount: 3,
          validCount: 3,
          invalidCount: 0,
          emptyCount: 0,
          distinctValueCount: 2
        }],
        frequencies: {
          '1:VAR': [
            {
              variableId: 'VAR', value: '0', label: 'Richtig', score: 1, count: 1, validOccurrenceCount: 1, percentage: 100 / 3
            },
            {
              variableId: 'VAR', value: '0 (INTENDED_INCOMPLETE)', label: 'Unvollständig', score: 0, count: 2, validOccurrenceCount: 2, percentage: 200 / 3
            }
          ]
        }
      }
    }));
    const [headers, ...rows] = (await service.exportAnalysisResultsAsCsv('job-1', 1)).split(/\r?\n/).map(row => row.split(';'));
    const columns = ['Antwortwert/Kategorie oder Code', 'Label', 'Score', 'Anzahl Antworten', 'Anteil gültig (%)'];
    expect(rows.map(row => columns.map(header => row[headers.indexOf(header)]))).toEqual([
      ['0', 'Richtig', '1', '1', '33.3'], ['0 (INTENDED_INCOMPLETE)', 'Unvollständig', '0', '2', '66.7']
    ]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await service.exportAnalysisResultsAsXlsx('job-1', 1) as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet('Antwortwerte')!;
    const xlsxHeaders = sheet.getRow(1).values as string[];
    expect(sheet.getRows(2, 2)?.map(row => columns.map(header => row.getCell(xlsxHeaders.indexOf(header)).value))).toEqual([
      ['0', 'Richtig', 1, 1, 33.3], ['0 (INTENDED_INCOMPLETE)', 'Unvollständig', 0, 2, 66.7]
    ]);
  });

  it.each(['null', 'NULL', ' null '])('preserves the literal answer %s in CSV and XLSX', async value => {
    const { jobQueueService, service } = createAnalysisFixture();
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob({
      data: { workspaceId: 1 },
      returnvalue: {
        total: 1,
        variableCombos: [{
          unitId: 1, unitName: 'UNIT', variableId: 'VAR', totalCount: 2, validCount: 1, invalidCount: 1, emptyCount: 1
        }],
        frequencies: {
          '1:VAR': [
            {
              variableId: 'VAR', value, count: 1, validOccurrenceCount: 1, percentage: 50, percentageValid: 100
            },
            {
              variableId: 'VAR', value: '', count: 1, validOccurrenceCount: 0, percentage: 50, percentageValid: 0
            }
          ]
        }
      }
    }));
    const csv = await service.exportAnalysisResultsAsCsv('job-1', 1);
    const [header, textRow, emptyRow] = csv.split(/\r?\n/).map(row => row.split(';'));
    expect(textRow[header.indexOf('Wert ist leer')]).toBe('nein');
    expect(textRow[header.indexOf('Anzahl gültiger Antworten')]).toBe('1');
    expect(emptyRow[header.indexOf('Wert ist leer')]).toBe('ja');

    const workbook = new ExcelJS.Workbook();
    const bytes = await service.exportAnalysisResultsAsXlsx('job-1', 1);
    await workbook.xlsx.load(bytes as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const sheet = workbook.getWorksheet('Antwortwerte')!;
    const headers = sheet.getRow(1).values as string[];
    expect(sheet.getRow(2).getCell(headers.indexOf('Wert ist leer')).value).toBe('nein');
    expect(sheet.getRow(3).getCell(headers.indexOf('Wert ist leer')).value).toBe('ja');
  });

  it.each(['   ', '[ ]', '[false, false]'])('marks the raw empty representation %s as empty in CSV', async value => {
    const { jobQueueService, service } = createAnalysisFixture();
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob({
      data: { workspaceId: 1 },
      returnvalue: {
        total: 1,
        variableCombos: [{
          unitId: 1, unitName: 'UNIT', variableId: 'VAR', totalCount: 1, validCount: 0, invalidCount: 1, emptyCount: 1
        }],
        frequencies: {
          '1:VAR': [{
            variableId: 'VAR', value, count: 1, validOccurrenceCount: 0, percentage: 100
          }]
        }
      }
    }));
    const csv = await service.exportAnalysisResultsAsCsv('job-1', 1);
    const [header, row] = csv.split(/\r?\n/);
    expect(row.split(';')[header.split(';').indexOf('Wert ist leer')]).toBe('ja');
  });
  it.each(['\u00a0', '[false, false]', ' \t'])('shares summary fallbacks between table and export for %j', async value => {
    const { jobQueueService, service } = createAnalysisFixture();
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob({
      data: { workspaceId: 1 },
      returnvalue: {
        total: 1,
        variableCombos: [{ unitId: 1, unitName: 'UNIT', variableId: 'VAR' }],
        frequencies: {
          '1:VAR': [
            {
              variableId: 'VAR', value, count: 2, percentage: 200 / 3
            },
            {
              variableId: 'VAR', value: 'null', count: 1, percentage: 100 / 3
            }
          ]
        }
      }
    }));
    const page = await service.getAnalysisResultsPage('job-1', 1);
    expect(page.rows?.find(row => row.value === value)).toMatchObject({
      totalCount: 3, emptyCount: 2, validCount: 1, invalidCount: 2, validOccurrenceCount: 0, percentageValid: 0
    });
    const csv = await service.exportAnalysisResultsAsCsv('job-1', 1);
    const [headers, ...rows] = csv.split(/\r?\n/).map(row => row.split(';'));
    const columns = ['Antworten gesamt', 'Antworten gültig', 'Fehlend/ungültig', 'Leere Rohwerte', 'Anzahl gültiger Antworten', 'Anteil gültig (%)'];
    expect(rows.map(row => columns.map(header => row[headers.indexOf(header)]))).toEqual([
      ['3', '1', '2', '2', '0', '0'], ['3', '1', '2', '2', '1', '100']
    ]);
  });
});
