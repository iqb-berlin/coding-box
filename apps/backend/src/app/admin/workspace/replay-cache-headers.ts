import { ConfigService } from '@nestjs/config';
import { Response } from 'express';

export function setReplayAssetCacheHeaders(res: Response, config: ConfigService): void {
  const configured = Number(config.get('REPLAY_PAYLOAD_BROWSER_CACHE_SECONDS'));
  const seconds = Number.isFinite(configured) ? Math.max(0, Math.floor(configured)) : 300;
  res.setHeader('Cache-Control', seconds > 0 ? `private, max-age=${seconds}` : 'no-store');
  // Express removes Content-Type on 304, before compression can append its Vary header.
  res.setHeader('Vary', 'Authorization, Accept-Encoding');
}
