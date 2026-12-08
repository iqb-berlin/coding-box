import { createHash } from 'node:crypto';
import { Response } from 'express';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { WorkspaceCodingReplayController } from './workspace-coding-replay.controller';
import FileUpload from '../../database/entities/file_upload.entity';
import { ReplayResourceNotFoundError } from '../../database/services/test-results';

jest.mock('libxmljs2', () => ({}));

type HeaderResponse = Response & {
  setHeader: jest.Mock;
};

describe('WorkspaceCodingReplayController', () => {
  const unitDef = [{ file_id: 'UNIT-1.VOUD', data: 'unit def', workspace_id: 12 }];
  const player = [{ file_id: 'PLAYER-1.2.0', data: 'player', workspace_id: 12 }];
  const vocs = [{ file_id: 'UNIT-1.VOCS', data: 'vocs', workspace_id: 12 }];
  const unitFile = {
    data: '<Unit><DefinitionRef player="Player-1.2" /></Unit>'
  } as FileUpload;
  const response = { responses: [{ id: 'var1', content: '[]' }] };

  let workspacePlayerService: {
    findUnitDef: jest.Mock;
    findUnit: jest.Mock;
    findPlayer: jest.Mock;
  };
  let workspaceFilesService: {
    getVocs: jest.Mock;
  };
  let workspaceTestResultsService: {
    findUnitResponse: jest.Mock;
  };

  const createResponse = (): HeaderResponse => ({
    setHeader: jest.fn()
  } as unknown as HeaderResponse);

  const expectHttpError = async (
    promise: Promise<unknown>,
    status: number,
    body?: unknown
  ): Promise<void> => {
    try {
      await promise;
      throw new Error('Expected an HttpException');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(status);
      if (body) {
        expect((error as HttpException).getResponse()).toEqual(body);
      }
    }
  };

  const createController = (
    replayPayloadBrowserCacheSeconds?: string, approved?: string
  ): WorkspaceCodingReplayController => {
    workspacePlayerService = {
      findUnitDef: jest.fn().mockResolvedValue(unitDef),
      findUnit: jest.fn().mockResolvedValue([unitFile]),
      findPlayer: jest.fn().mockResolvedValue(player)
    };
    workspaceFilesService = {
      getVocs: jest.fn().mockResolvedValue(vocs)
    };
    workspaceTestResultsService = {
      findUnitResponse: jest.fn().mockResolvedValue(response)
    };

    return new WorkspaceCodingReplayController(
      { generateReplayUrlForResponse: jest.fn() } as never,
      workspacePlayerService as never,
      workspaceFilesService as never,
      workspaceTestResultsService as never,
      { get: (key: string) => (key === 'REPLAY_HIGHLIGHT_PLAYER_SHA256' ? approved : replayPayloadBrowserCacheSeconds) } as never
    );
  };

  it('should return cacheable replay assets without test-person data', async () => {
    const controller = createController();
    const res = createResponse();

    const result = await controller.getReplayAssets(12, 'unit-1', res);

    expect(result).toEqual({
      unitDef,
      player,
      vocs
    });
    expect(workspacePlayerService.findUnitDef).toHaveBeenCalledWith(12, 'UNIT-1');
    expect(workspacePlayerService.findUnit).toHaveBeenCalledWith(12, 'UNIT-1');
    expect(workspaceFilesService.getVocs).toHaveBeenCalledWith(12, 'UNIT-1');
    expect(workspacePlayerService.findPlayer).toHaveBeenCalledWith(12, 'PLAYER-1.2.0');
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, max-age=300');
    expect(res.setHeader).toHaveBeenCalledWith('Vary', 'Authorization');
  });

  it('binds the actual player bytes, Unit bases and referenced scheme in both replay endpoints', async () => {
    const controller = createController('300', createHash('sha256').update('player').digest('hex'));
    workspacePlayerService.findUnit.mockResolvedValue([{
      data: `<Unit>
      <DefinitionRef player="Player-1.2"/><CodingSchemeRef schemer="S">shared.vocs</CodingSchemeRef>
      <BaseVariables><Variable id="a" alias="A" type="string"/></BaseVariables></Unit>`
    }]);
    const res = createResponse();
    const assets = await controller.getReplayAssets(12, 'unit-1', res);
    expect(workspaceFilesService.getVocs).toHaveBeenCalledWith(12, 'SHARED');
    expect(assets.highlightBaseVariables).toEqual([{ id: 'a', alias: 'A', type: 'string' }]);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(await controller.getReplayPayload(12, 'person', 'unit-1', res)).toMatchObject(assets);
    workspacePlayerService.findPlayer.mockResolvedValue([{ ...player[0], data: 'changed player' }]);
    expect(await controller.getReplayAssets(12, 'unit-1', res)).not.toHaveProperty('highlightBaseVariables');
  });

  it('honors lowercase scheme references in document order like the workspace import', async () => {
    const controller = createController();
    workspacePlayerService.findUnit.mockResolvedValue([{
      data: `<Unit><DefinitionRef player="Player-1.2"/><CodingSchemeRef/>
        <codingSchemeRef schemer="S">shared.vocs</codingSchemeRef><CodingSchemeRef>other.vocs</CodingSchemeRef></Unit>`
    }]);
    await controller.getReplayAssets(12, 'unit-1', createResponse());
    expect(workspaceFilesService.getVocs).toHaveBeenCalledWith(12, 'SHARED');
  });

  it('uses the XML text alias before the attribute and keeps the attribute for empty text', async () => {
    const controller = createController('300', createHash('sha256').update('player').digest('hex'));
    workspacePlayerService.findUnit.mockResolvedValue([{
      data: `<Unit><DefinitionRef player="Player-1.2"/><BaseVariables>
        <Variable id="V1"> Antwort </Variable>
        <Variable id="V2" alias="previous"> new </Variable>
        <Variable id="V3" alias="attribute">  </Variable></BaseVariables></Unit>`
    }]);
    const assets = await controller.getReplayAssets(12, 'unit-1', createResponse());
    expect(assets.highlightBaseVariables).toEqual([
      { id: 'V1', alias: 'Antwort' }, { id: 'V2', alias: 'new' }, { id: 'V3', alias: 'attribute' }
    ]);
  });

  it('should return replay response separately from static assets', async () => {
    const controller = createController();
    const res = createResponse();

    const result = await controller.getReplayResponse(
      12,
      'person@code@booklet',
      'unit-1',
      res
    );

    expect(result).toEqual({
      response,
      serverTimings: expect.objectContaining({
        findUnitResponseMs: expect.any(Number),
        totalMs: expect.any(Number)
      })
    });
    expect(workspaceTestResultsService.findUnitResponse).toHaveBeenCalledWith(
      12,
      'person@code@booklet',
      'unit-1'
    );
    expect(workspacePlayerService.findUnitDef).not.toHaveBeenCalled();
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.setHeader).toHaveBeenCalledWith('Vary', 'Authorization');
  });

  it('should keep the combined replay payload route compatible', async () => {
    const controller = createController('60');
    const res = createResponse();

    const result = await controller.getReplayPayload(
      12,
      'person@code@booklet',
      'unit-1',
      res
    );

    expect(result).toEqual({
      unitDef,
      player,
      vocs,
      response,
      serverTimings: expect.objectContaining({
        payloadFindUnitDefMs: expect.any(Number),
        payloadFindUnitMs: expect.any(Number),
        payloadGetVocsMs: expect.any(Number),
        payloadExtractPlayerIdMs: expect.any(Number),
        payloadFindPlayerMs: expect.any(Number),
        payloadFindUnitResponseMs: expect.any(Number),
        payloadTotalMs: expect.any(Number)
      })
    });
    expect(workspacePlayerService.findUnitDef).toHaveBeenCalledWith(12, 'UNIT-1');
    expect(workspaceTestResultsService.findUnitResponse).toHaveBeenCalledWith(
      12,
      'person@code@booklet',
      'unit-1'
    );
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.setHeader).toHaveBeenCalledWith('Vary', 'Authorization');
  });

  it('should disable browser caching when the replay cache TTL is zero', async () => {
    const controller = createController('0');
    const res = createResponse();

    await controller.getReplayAssets(12, 'unit-1', res);

    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.setHeader).toHaveBeenCalledWith('Vary', 'Authorization');
  });

  it.each([
    {
      prepare: () => workspacePlayerService.findUnitDef.mockResolvedValueOnce([]),
      code: 'REPLAY_UNIT_DEFINITION_NOT_FOUND',
      message: 'Replay unit definition was not found.'
    },
    {
      prepare: () => workspacePlayerService.findUnit.mockResolvedValueOnce([]),
      code: 'REPLAY_UNIT_NOT_FOUND',
      message: 'Replay unit was not found.'
    },
    {
      prepare: () => workspacePlayerService.findPlayer.mockResolvedValueOnce([]),
      code: 'REPLAY_PLAYER_NOT_FOUND',
      message: 'Replay player was not found.'
    }
  ])('should map missing replay assets to a typed 404 ($code)', async ({
    prepare,
    code,
    message
  }) => {
    const controller = createController();
    const res = createResponse();
    prepare();

    await expectHttpError(
      controller.getReplayAssets(12, 'unit-1', res),
      404,
      { statusCode: 404, code, message }
    );

    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.setHeader).toHaveBeenCalledWith('Vary', 'Authorization');
  });

  it('should use the same typed error contract on the legacy payload route', async () => {
    const controller = createController();
    const res = createResponse();
    workspacePlayerService.findUnitDef.mockResolvedValueOnce([]);

    await expectHttpError(
      controller.getReplayPayload(12, 'person@code@booklet', 'unit-1', res),
      404,
      {
        statusCode: 404,
        code: 'REPLAY_UNIT_DEFINITION_NOT_FOUND',
        message: 'Replay unit definition was not found.'
      }
    );
  });

  it.each([
    {
      run: (
        controller: WorkspaceCodingReplayController,
        res: HeaderResponse
      ) => controller.getReplayResponse(12, 'person@code@booklet', 'unit-1', res)
    },
    {
      run: (
        controller: WorkspaceCodingReplayController,
        res: HeaderResponse
      ) => controller.getReplayPayload(12, 'person@code@booklet', 'unit-1', res)
    }
  ])('should map response-domain errors consistently', async ({ run }) => {
    const controller = createController();
    const res = createResponse();
    workspaceTestResultsService.findUnitResponse.mockRejectedValueOnce(
      new ReplayResourceNotFoundError('REPLAY_PERSON_NOT_FOUND')
    );

    await expectHttpError(run(controller, res), 404, {
      statusCode: 404,
      code: 'REPLAY_PERSON_NOT_FOUND',
      message: 'Replay person was not found.'
    });
  });

  it('should preserve existing HTTP exceptions', async () => {
    const controller = createController();
    const res = createResponse();
    workspaceTestResultsService.findUnitResponse.mockRejectedValueOnce(
      new ForbiddenException()
    );

    await expectHttpError(
      controller.getReplayResponse(12, 'person@code@booklet', 'unit-1', res),
      403
    );
  });

  it.each([
    {
      prepare: () => workspacePlayerService.findUnit.mockResolvedValueOnce([
        { data: '<Unit>' } as FileUpload
      ])
    },
    {
      prepare: () => workspacePlayerService.findUnit.mockResolvedValueOnce([
        {
          data: '<Unit><DefinitionRef player="123" /></Unit>'
        } as FileUpload
      ])
    },
    {
      prepare: () => workspaceTestResultsService.findUnitResponse
        .mockRejectedValueOnce(new Error('database unavailable')),
      responseOnly: true
    }
  ])('should keep unexpected replay failures as HTTP 500', async ({
    prepare,
    responseOnly
  }) => {
    const controller = createController();
    const res = createResponse();
    prepare();

    const request = responseOnly ?
      controller.getReplayResponse(12, 'person@code@booklet', 'unit-1', res) :
      controller.getReplayAssets(12, 'unit-1', res);
    await expectHttpError(request, 500);
  });
});
