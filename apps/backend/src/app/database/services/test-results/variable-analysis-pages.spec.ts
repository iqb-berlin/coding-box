import { createAnalysisFixture, createJob } from './variable-analysis-test.factory';

describe('VariableAnalysisService result pages', () => {
  it.each(['direct', 'chunked'])('shows A and a exactly once across the default page boundary (%s)', async storage => {
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
    const variableCombos = Array.from({ length: 49 }, (_, i) => ({
      unitId: i + 1, unitName: `U${i + 1}`, variableId: 'v'
    }));
    // The last variable starts on row 49. Its values arrive in descending frequency order.
    const frequencies = Object.fromEntries(variableCombos.map(({ unitId }) => [
      `${unitId}:v`,
      unitId === 49 ?
        [{ value: 'A', count: 3 }, { value: 'a', count: 2 }, { value: '0', count: 1 }] :
        [{ value: `x${unitId}`, count: 1 }]
    ]));
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob());
    cacheService.get.mockImplementation(async (key: string) => {
      if (storage === 'direct') return { variableCombos, frequencies, total: variableCombos.length };
      if (key.endsWith(':variable-combos:0')) return variableCombos;
      if (key.endsWith(':frequencies:0')) return Object.entries(frequencies);
      return {
        storage: 'chunked', total: variableCombos.length, variableComboChunks: 1, frequencyChunks: 1
      };
    });

    const first = await service.getAnalysisResultsPage('job-1', 1);
    const second = await service.getAnalysisResultsPage('job-1', 1, { page: 2 });
    expect(first).toMatchObject({ rowTotal: 51, pageSize: 50, totalPages: 2 });
    expect(first.rows?.slice(-2)).toMatchObject([{ value: '0', count: 1 }, { value: 'A', count: 3 }]);
    expect(second.rows).toMatchObject([{ value: 'a', count: 2 }]);
  });

  it.each([true, false])('returns identical sorted pages across cache blocks with schema visibility %s', async includeSchemaCodes => {
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
    const variableCombos = ['A', 'B', 'C', 'hidden'].map((variableId, index) => ({
      unitId: index + 1, unitName: index === 3 ? 'Other' : 'Unit', variableId
    }));
    const frequency = (value: string, count: number) => ({ value, count, percentage: count * 10 });
    const frequencies = {
      '1:A': [frequency('z', 1), frequency('x', 4), frequency('y', 2)],
      '2:B': [frequency('b', 5), frequency('a', 3)],
      '3:C': [{ ...frequency('supplement', 0), isSchemaSupplemental: true }],
      '4:hidden': [frequency('hidden', 10)]
    };
    const manifest = {
      storage: 'chunked', workspaceId: 1, total: 4, variableComboChunks: 2, frequencyChunks: 2
    };
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob());
    const options = {
      search: 'UNIT', sortBy: 'count', sortDirection: 'desc', pageSize: 2, includeSchemaCodes
    };
    const fetchPages = () => Promise.all([1, 2, 3].map(page => service.getAnalysisResultsPage('job-1', 1, { ...options, page })));
    cacheService.get.mockResolvedValue({ variableCombos, frequencies, total: 4 });
    const direct = await fetchPages();
    cacheService.get.mockImplementation(async (key: string) => {
      if (key.endsWith(':variable-combos:0')) return variableCombos.slice(0, 2);
      if (key.endsWith(':variable-combos:1')) return variableCombos.slice(2);
      if (key.endsWith(':frequencies:0')) return Object.entries(frequencies).slice(1);
      if (key.endsWith(':frequencies:1')) return Object.entries(frequencies).slice(0, 1);
      return manifest;
    });
    const chunked = await fetchPages();
    expect(direct.flatMap(page => page.rows?.map(row => row.value))).toEqual([
      'b', 'x', 'a', 'y', 'z', includeSchemaCodes ? 'supplement' : ''
    ]);
    chunked.forEach((page, index) => {
      const expected = direct[index];
      expect(page).toMatchObject({
        rows: expected.rows,
        variableCombos: expected.variableCombos,
        frequencies: expected.frequencies,
        total: 3,
        unfilteredTotal: 4,
        rowTotal: 6,
        pageableRowTotal: 6,
        page: index + 1,
        totalPages: 3
      });
    });
  });

  it('returns one filtered page from chunked cached results', async () => {
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(
      createJob({
        returnvalue: {
          cacheKey: 'variable-analysis:1:job-1',
          workspaceId: 1,
          total: 3,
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
        total: 3,
        variableComboChunks: 1,
        frequencyChunks: 1,
        storedAt: '2026-05-26T00:00:00.000Z'
      })
      .mockResolvedValueOnce([
        {
          unitId: 1,
          unitName: 'UNIT_A',
          variableId: 'VAR_EMPTY',
          totalCount: 10,
          emptyCount: 2,
          emptyPercentage: 20,
          distinctValueCount: 2,
          statusCounts: []
        },
        {
          unitId: 2,
          unitName: 'UNIT_B',
          variableId: 'VAR_FULL',
          totalCount: 10,
          emptyCount: 0,
          emptyPercentage: 0,
          distinctValueCount: 1,
          statusCounts: []
        },
        {
          unitId: 3,
          unitName: 'OTHER',
          variableId: 'VAR_EMPTY_2',
          totalCount: 10,
          emptyCount: 1,
          emptyPercentage: 10,
          distinctValueCount: 2,
          statusCounts: []
        }
      ])
      .mockResolvedValueOnce([
        [
          '1:VAR_EMPTY',
          [
            {
              unitId: 1,
              unitName: 'UNIT_A',
              variableId: 'VAR_EMPTY',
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
              unitName: 'UNIT_B',
              variableId: 'VAR_FULL',
              value: 'x',
              count: 10,
              percentage: 100
            }
          ]
        ],
        [
          '3:VAR_EMPTY_2',
          [
            {
              unitId: 3,
              unitName: 'OTHER',
              variableId: 'VAR_EMPTY_2',
              value: '',
              count: 1,
              percentage: 10
            }
          ]
        ]
      ]);

    await expect(
      service.getAnalysisResultsPage('job-1', 1, {
        page: 1,
        pageSize: 1,
        search: 'UNIT',
        onlyEmpty: true
      })
    ).resolves.toMatchObject({
      variableCombos: [expect.objectContaining({ unitName: 'UNIT_A' })],
      frequencies: {
        '1:VAR_EMPTY': [expect.objectContaining({ value: '' })]
      },
      total: 1,
      rowTotal: 1,
      rows: [expect.objectContaining({ unitName: 'UNIT_A', value: '' })],
      unfilteredTotal: 3,
      page: 1,
      pageSize: 1,
      totalPages: 1
    });
  });

  it('sorts flattened result rows before paginating', async () => {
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
              emptyCount: 0,
              emptyPercentage: 0,
              distinctValueCount: 2,
              statusCounts: []
            }
          ],
          frequencies: {
            '1:VAR': [
              {
                unitId: 1,
                unitName: 'UNIT',
                variableId: 'VAR',
                value: 'low',
                count: 2,
                percentage: 20
              },
              {
                unitId: 1,
                unitName: 'UNIT',
                variableId: 'VAR',
                value: 'high',
                count: 8,
                percentage: 80
              }
            ]
          },
          total: 1
        }
      })
    );

    await expect(
      service.getAnalysisResultsPage('job-1', 1, {
        page: 1,
        pageSize: 1,
        sortBy: 'count',
        sortDirection: 'desc'
      })
    ).resolves.toMatchObject({
      rows: [expect.objectContaining({ value: 'high', count: 8 })],
      rowTotal: 2,
      totalPages: 2
    });
  });

  it('keeps missing sort values last when sorting rows descending', async () => {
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
              totalCount: 3,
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
                value: 'missing',
                count: 1,
                percentage: 33.3
              },
              {
                unitId: 1,
                unitName: 'UNIT',
                variableId: 'VAR',
                value: 'alpha',
                label: 'Alpha',
                count: 1,
                percentage: 33.3
              },
              {
                unitId: 1,
                unitName: 'UNIT',
                variableId: 'VAR',
                value: 'beta',
                label: 'Beta',
                count: 1,
                percentage: 33.3
              }
            ]
          },
          total: 1
        }
      })
    );

    const page = await service.getAnalysisResultsPage('job-1', 1, {
      sortBy: 'label',
      sortDirection: 'desc'
    });

    expect(page.rows?.map(row => row.value)).toEqual([
      'beta',
      'alpha',
      'missing'
    ]);
  });

  it.each(['direct', 'chunked'])('breaks ties consistently across %s pages, including missing scores', async storage => {
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
    const combo = {
      unitId: 1, unitName: 'U', variableId: 'v', distinctValueCount: 6, totalCount: 10, validCount: 5
    };
    const variableCombos = [combo];
    const row = {
      variableId: 'v', count: 1, percentage: 10, value: 'A2'
    };
    const frequencies = {
      '1:v': [
        { ...row, value: 'A10', score: null },
        { ...row, score: 2, position: 2 },
        { ...row, value: 'A1', score: 1 },
        { ...row, score: 2, position: 1 },
        {
          ...row, isSchemaOnly: true, count: 0, percentage: 0
        }
      ]
    };
    const manifest = {
      storage: 'chunked', workspaceId: 1, total: 1, variableComboChunks: 1, frequencyChunks: 1
    };
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob());
    cacheService.get.mockImplementation(async (key: string) => {
      if (key.endsWith(':variable-combos:0')) return variableCombos;
      if (key.endsWith(':frequencies:0')) return Object.entries(frequencies);
      return storage === 'chunked' ? manifest : { variableCombos, frequencies, total: 1 };
    });

    const options = { sortBy: 'score', sortDirection: 'desc', pageSize: 2 };
    const first = await service.getAnalysisResultsPage('job-1', 1, options);
    const second = await service.getAnalysisResultsPage('job-1', 1, { ...options, page: 2 });
    const last = await service.getAnalysisResultsPage('job-1', 1, { ...options, page: 3 });

    expect(first.rows?.map(item => item.position)).toEqual([1, 2]);
    expect(first.rows?.[0]).toMatchObject({ hiddenValueCount: 2, percentageValid: 20 });
    expect(second.rows?.map(item => item.value)).toEqual(['A1', 'A2']);
    expect(second.rows?.[1].isSchemaOnly).toBe(true);
    expect(last.rows?.map(item => item.value)).toEqual(['A10']);
  });

  it('counts hidden variables and schema-only placeholders before filtering a direct result', async () => {
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
    const variableCombos = ['observed', 'supplement', 'absent'].map(variableId => ({
      unitId: 1, unitName: 'U', variableId
    }));
    const frequency = {
      variableId: 'supplement', value: 'A', count: 0, percentage: 0, isSchemaOnly: true, isSchemaSupplemental: true
    };
    const frequencies = {
      '1:observed': [{ value: 'a', count: 1 }, { value: 'b', count: 2 }],
      '1:supplement': [frequency, { ...frequency, value: 'B' }]
    };
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob());
    cacheService.get.mockResolvedValue({ variableCombos, frequencies, total: 3 });

    const page = await service.getAnalysisResultsPage('job-1', 1, { search: 'observed' });
    expect(page).toMatchObject({
      total: 1, rowTotal: 2, unfilteredTotal: 3, unfilteredRowTotal: 4
    });
    const withSchema = await service.getAnalysisResultsPage('job-1', 1, {
      search: 'absent', includeSchemaCodes: true
    });
    expect(withSchema.unfilteredRowTotal).toBe(5);
    expect(withSchema.rows).toEqual([expect.objectContaining({ variableId: 'absent', isSchemaOnly: true })]);
  });

  it('sorts chunked rows before returning a bounded result page', async () => {
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
    const manifest = {
      storage: 'chunked',
      workspaceId: 1,
      total: 2,
      variableComboChunks: 1,
      frequencyChunks: 1,
      storedAt: '2026-05-26T00:00:00.000Z'
    };
    const variableCombos = [
      {
        unitId: 1,
        unitName: 'UNIT_A',
        variableId: 'VAR_A',
        totalCount: 10,
        emptyCount: 0,
        emptyPercentage: 0,
        distinctValueCount: 2,
        statusCounts: []
      },
      {
        unitId: 2,
        unitName: 'UNIT_B',
        variableId: 'VAR_B',
        totalCount: 10,
        emptyCount: 0,
        emptyPercentage: 0,
        distinctValueCount: 2,
        statusCounts: []
      }
    ];
    const frequencyChunks = [
      [
        '1:VAR_A',
        [
          {
            unitId: 1,
            unitName: 'UNIT_A',
            variableId: 'VAR_A',
            value: 'middle',
            count: 5,
            percentage: 50
          },
          {
            unitId: 1,
            unitName: 'UNIT_A',
            variableId: 'VAR_A',
            value: 'low',
            count: 1,
            percentage: 10
          }
        ]
      ],
      [
        '2:VAR_B',
        [
          {
            unitId: 2,
            unitName: 'UNIT_B',
            variableId: 'VAR_B',
            value: 'high',
            count: 8,
            percentage: 80
          },
          {
            unitId: 2,
            unitName: 'UNIT_B',
            variableId: 'VAR_B',
            value: 'lowest',
            count: 0,
            percentage: 0
          }
        ]
      ]
    ];
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob());
    cacheService.get
      .mockResolvedValueOnce(manifest)
      .mockResolvedValueOnce(variableCombos)
      .mockResolvedValueOnce(frequencyChunks);

    const page = await service.getAnalysisResultsPage('job-1', 1, {
      page: 1,
      pageSize: 2,
      sortBy: 'count',
      sortDirection: 'desc'
    });

    expect(page.rows?.map(row => row.value)).toEqual(['high', 'middle']);
    expect(page.rowTotal).toBe(4);
    expect(page.totalPages).toBe(2);
    expect(Object.values(page.frequencies).flat()).toHaveLength(2);
  });

  it('caps the pageable chunked row window for deep sorted pages', async () => {
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
    Object.defineProperty(service, 'MAX_SORTED_PAGE_WINDOW_ROWS', {
      value: 2
    });
    const manifest = {
      storage: 'chunked',
      workspaceId: 1,
      total: 2,
      variableComboChunks: 1,
      frequencyChunks: 1,
      storedAt: '2026-05-26T00:00:00.000Z'
    };
    const variableCombos = [
      {
        unitId: 1,
        unitName: 'UNIT_A',
        variableId: 'VAR_A',
        totalCount: 10,
        emptyCount: 0,
        emptyPercentage: 0,
        distinctValueCount: 2,
        statusCounts: []
      },
      {
        unitId: 2,
        unitName: 'UNIT_B',
        variableId: 'VAR_B',
        totalCount: 10,
        emptyCount: 0,
        emptyPercentage: 0,
        distinctValueCount: 2,
        statusCounts: []
      }
    ];
    const frequencyChunks = [
      [
        '1:VAR_A',
        [
          {
            unitId: 1,
            unitName: 'UNIT_A',
            variableId: 'VAR_A',
            value: 'middle',
            count: 5,
            percentage: 50
          },
          {
            unitId: 1,
            unitName: 'UNIT_A',
            variableId: 'VAR_A',
            value: 'low',
            count: 1,
            percentage: 10
          }
        ]
      ],
      [
        '2:VAR_B',
        [
          {
            unitId: 2,
            unitName: 'UNIT_B',
            variableId: 'VAR_B',
            value: 'high',
            count: 8,
            percentage: 80
          },
          {
            unitId: 2,
            unitName: 'UNIT_B',
            variableId: 'VAR_B',
            value: 'lowest',
            count: 0,
            percentage: 0
          }
        ]
      ]
    ];
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob());
    cacheService.get
      .mockResolvedValueOnce(manifest)
      .mockResolvedValueOnce(variableCombos)
      .mockResolvedValueOnce(frequencyChunks);

    const page = await service.getAnalysisResultsPage('job-1', 1, {
      page: 3,
      pageSize: 2,
      sortBy: 'count',
      sortDirection: 'desc'
    });

    expect(page.page).toBe(1);
    expect(page.maxPage).toBe(1);
    expect(page.rowTotal).toBe(4);
    expect(page.pageableRowTotal).toBe(2);
    expect(page.totalPages).toBe(1);
    expect(page.rows?.map(row => row.value)).toEqual(['high', 'middle']);
  });

  it('applies schema code visibility to chunked cached result pages', async () => {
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
        variableId: 'VAR',
        totalCount: 4,
        emptyCount: 0,
        emptyPercentage: 0,
        distinctValueCount: 3,
        statusCounts: []
      }
    ];
    const frequencyChunks = [
      [
        '1:VAR',
        [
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
      .mockResolvedValueOnce(frequencyChunks)
      .mockResolvedValueOnce(manifest)
      .mockResolvedValueOnce(variableCombos)
      .mockResolvedValueOnce(frequencyChunks);

    await expect(
      service.getAnalysisResultsPage('job-1', 1, {
        page: 1,
        pageSize: 10
      })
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
        page: 1,
        pageSize: 10,
        includeSchemaCodes: true
      })
    ).resolves.toMatchObject({
      frequencies: {
        '1:VAR': [
          { value: 'A' },
          { value: 'B', count: 0 },
          { value: 'Z' }
        ]
      }
    });
  });

  it('keeps chunked variables visible when default schema filtering leaves no frequency rows', async () => {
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

    const page = await service.getAnalysisResultsPage('job-1', 1, {
      page: 1,
      pageSize: 10
    });

    expect(page).toMatchObject({
      variableCombos: [expect.objectContaining({ variableId: 'MISSING' })],
      frequencies: {
        '1:MISSING': [
          expect.objectContaining({
            value: '',
            count: 0,
            percentage: 0,
            isSchemaOnly: true
          })
        ]
      },
      total: 1,
      rowTotal: 1,
      rows: [
        expect.objectContaining({
          unitName: 'UNIT',
          variableId: 'MISSING',
          value: '',
          count: 0,
          totalCount: 0
        })
      ]
    });
  });
});
