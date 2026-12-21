import { ConfigService } from '@nestjs/config';
import { Response } from 'express';
import { SESSION_HEADER } from '../../../../../../api-dto/browser-session';

export function setReplayAssetCacheHeaders(res: Response, config: ConfigService): void {
  // A controller may already have replaced the guard's cache header before resolving the player.
  if (res.req?.get(SESSION_HEADER)) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Vary', `Authorization, ${SESSION_HEADER}, Accept-Encoding`);
    return;
  }
  const configured = Number(config.get('REPLAY_PAYLOAD_BROWSER_CACHE_SECONDS'));
  const seconds = Number.isFinite(configured) ? Math.max(0, Math.floor(configured)) : 300;
  res.setHeader('Cache-Control', seconds > 0 ? `private, max-age=${seconds}` : 'no-store');
  // Express removes Content-Type on 304, before compression can append its Vary header.
  res.setHeader('Vary', 'Authorization, Accept-Encoding');
}
