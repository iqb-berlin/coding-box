import { ConfigService } from '@nestjs/config';
import { Response } from 'express';
import { WorkspacePlayerService } from '../../database/services/workspace';
import { WorkspacePlayerController } from './workspace-player.controller';

describe('reusable replay player', () => {
  const findPlayer = jest.fn();
  const controller = new WorkspacePlayerController({ findPlayer } as unknown as WorkspacePlayerService, new ConfigService({
    REPLAY_PAYLOAD_BROWSER_CACHE_SECONDS: '45'
  }));
  const res = { setHeader: jest.fn() } as unknown as Response;

  beforeEach(() => jest.clearAllMocks());

  it('caches a resolved player for this workspace and credential', async () => {
    const player = [{ data: 'html' }];
    findPlayer.mockResolvedValue(player);
    await expect(controller.findPlayer(4, 'ASPECT-2.0.0', res, 'player')).resolves.toEqual(player);
    expect(findPlayer).toHaveBeenCalledWith(4, 'ASPECT-2.0.0');
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, max-age=45');
    expect(res.setHeader).toHaveBeenCalledWith('Vary', 'Authorization, Accept-Encoding');
  });

  it('preserves no-store for a cookie-authenticated player', async () => {
    const browser = {
      req: { get: (name: string) => (name === 'X-Coding-Box-Revision' ? 'login' : undefined) },
      setHeader: jest.fn()
    } as unknown as Response;
    findPlayer.mockResolvedValue([{ data: 'html' }]);
    await controller.findPlayer(4, 'ASPECT-2.0.0', browser, 'player');
    expect(browser.setHeader).toHaveBeenNthCalledWith(2, 'Cache-Control', 'private, no-store');
    expect(browser.setHeader).toHaveBeenCalledWith('Vary', 'Authorization, X-Coding-Box-Revision, Accept-Encoding');
  });

  it('keeps missing players out of cache and preserves the replay error code', async () => {
    findPlayer.mockResolvedValue([]);
    await expect(controller.findPlayer(4, 'MISSING', res, 'player')).rejects.toMatchObject({
      response: { statusCode: 404, code: 'REPLAY_PLAYER_NOT_FOUND' }
    });
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    await expect(controller.findPlayer(4, 'MISSING', res)).resolves.toEqual([]);
  });
});
