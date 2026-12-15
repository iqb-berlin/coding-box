import { ResponseEntity } from '../../entities/response.entity';
import { CodingFileCacheService } from './coding-file-cache.service';
import { CodingItemBuilderService, CodingItemVersionRow } from './coding-item-builder.service';
import { CodingReplayAnchorService } from './coding-replay-anchor.service';

describe('CodingItemBuilderService', () => {
  const createService = (replayAnchor?: string) => {
    const fileCacheService = {
      loadVoudData: jest.fn().mockResolvedValue(new Map())
    } as unknown as CodingFileCacheService;
    const replayAnchorService = replayAnchor ?
      {
        resolveVariableAnchor: jest.fn().mockResolvedValue(replayAnchor)
      } as unknown as CodingReplayAnchorService :
      undefined;

    return new CodingItemBuilderService(fileCacheService, replayAnchorService);
  };

  const createResponse = (value: string): ResponseEntity => ({
    id: 1,
    variableid: 'VAR1',
    value,
    status_v1: null,
    code_v1: null,
    score_v1: null,
    unit: {
      name: 'UNIT1',
      alias: 'Unit 1',
      booklet: {
        person: { login: 'login', code: 'code', group: 'group' },
        bookletinfo: { name: 'BOOKLET1' }
      }
    }
  } as unknown as ResponseEntity);

  const row: CodingItemVersionRow = {
    id: 1,
    unitKey: 'UNIT1',
    unitAlias: 'Unit 1',
    personLogin: 'login',
    personCode: 'code',
    personGroup: 'group',
    bookletName: 'BOOKLET1',
    variableId: 'VAR1',
    value: 'Antworttext',
    statusV1: 8,
    codeV1: 1,
    scoreV1: 2,
    statusV2: 5,
    codeV2: 0,
    scoreV2: 0,
    statusV3: 1,
    codeV3: null,
    scoreV3: null
  };
  const options = {
    workspaceId: 1,
    version: 'v1' as const,
    authToken: 'token',
    serverUrl: 'http://server',
    exportProfile: {
      id: 1,
      label: 'Test',
      byCode: new Map(),
      byId: new Map([['mnr', {
        id: 'mnr', label: 'MNR', code: -16, score: null
      }]])
    }
  };

  it.each(['v1', 'v2', 'v3'] as const)('aligns the cumulative %s row with the header and applies the profile', async version => {
    const service = createService();
    const item = await service.buildCodingItemWithVersionRow(row, { ...options, version });
    const expected = {
      unit_key: 'UNIT1',
      unit_alias: 'Unit 1',
      person_login: 'login',
      person_code: 'code',
      person_group: 'group',
      booklet_name: 'BOOKLET1',
      variable_id: 'VAR1',
      variable_page: '0',
      variable_anchor: 'VAR1',
      value: 'Antworttext',
      status_v1: 'CODING_INCOMPLETE',
      code_v1: 1,
      score_v1: 2,
      ...(version !== 'v1' ? { status_v2: 'CODING_COMPLETE', code_v2: 0, score_v2: 0 } : {}),
      ...(version === 'v3' ? { status_v3: 'NOT_REACHED', code_v3: -16, score_v3: 'NA' } : {})
    };
    expect(item).toEqual(expected);
    expect(service.getHeadersForVersion(version)).toEqual(Object.keys(expected));
  });

  it('fails the export explicitly when a required profile entry is missing', async () => {
    await expect(createService().buildCodingItemWithVersionRow(
      { ...row, codeV1: -3 }, options
    )).rejects.toThrow('Missing export value mir in profile 1');
  });

  it('applies v1 profile values, preserves an empty status and omits disabled response columns', async () => {
    const service = createService();
    const item = await service.buildCodingItemWithVersionRow({
      ...row, statusV1: 1, codeV1: null, scoreV1: null, statusV2: null
    }, { ...options, version: 'v2', includeResponseValues: false });
    expect(item).toMatchObject({ code_v1: -16, score_v1: 'NA', status_v2: '' });
    expect(item).not.toHaveProperty('value');
    expect(service.getHeadersForVersion('v2', false)).toEqual(Object.keys(item ?? {}));
  });

  it('keeps the snapshot page and anchor in replay URLs and appends the URL last', async () => {
    const item = await createService().buildCodingItemWithVersionRow(row, {
      ...options,
      snapshotPage: '2',
      includeReplayUrls: true,
      variableAnchorMaps: new Map([['UNIT1', new Map([['VAR1', 'Text 1']])]])
    });
    expect(item?.url).toBe('http://server/#/replay/login@code@group@BOOKLET1/UNIT1/2/Text%201?auth=token');
    expect(Object.keys(item ?? {}).pop()).toBe('url');
  });

  it('suppresses GeoGebra values unless requested', async () => {
    const service = createService();
    const geoRow = { ...row, value: 'UEsDBA==' };
    await expect(service.buildCodingItemWithVersionRow(geoRow, options)).resolves.toMatchObject({ value: '[GeoGebra]' });
    await expect(service.buildCodingItemWithVersionRow(geoRow, { ...options, includeGeoGebraResponseValues: true }))
      .resolves.toMatchObject({ value: geoRow.value });
  });

  it('encodes replay anchor overrides in replay URLs', async () => {
    await expect(
      createService('TEXT/Anchor 1').buildCodingItem(
        createResponse('Antwort'),
        'token',
        'http://server',
        1
      )
    ).resolves.toMatchObject({
      variable_anchor: 'TEXT/Anchor 1',
      url: 'http://server/#/replay/login@code@group@BOOKLET1/UNIT1/0/TEXT%2FAnchor%201?auth=token'
    });
  });

  it('uses provided replay anchor maps without resolving anchors per item', async () => {
    const fileCacheService = {
      loadVoudData: jest.fn().mockResolvedValue(new Map())
    } as unknown as CodingFileCacheService;
    const replayAnchorService = {
      resolveVariableAnchor: jest.fn().mockResolvedValue('SHOULD_NOT_BE_USED')
    } as unknown as CodingReplayAnchorService;
    const service = new CodingItemBuilderService(fileCacheService, replayAnchorService);
    const variableAnchorMaps = new Map([
      ['UNIT1', new Map([['VAR1', 'BATCH/Anchor 1']])]
    ]);

    await expect(
      service.buildCodingItem(
        createResponse('Antwort'),
        'token',
        'http://server',
        1,
        variableAnchorMaps
      )
    ).resolves.toMatchObject({
      variable_anchor: 'BATCH/Anchor 1',
      url: 'http://server/#/replay/login@code@group@BOOKLET1/UNIT1/0/BATCH%2FAnchor%201?auth=token'
    });
    expect(replayAnchorService.resolveVariableAnchor).not.toHaveBeenCalled();
  });
});
