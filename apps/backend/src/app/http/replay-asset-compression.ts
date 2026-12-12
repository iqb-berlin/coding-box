import type { INestApplication } from '@nestjs/common';
import compression from 'compression';

export function useReplayAssetCompression(app: INestApplication): void {
  app.use(/^\/api\/admin\/workspace\/\d+\/(?:replay-assets|player)\/[^/]+\/?$/i, compression({
    filter: (req, res) => res.statusCode === 200 && compression.filter(req, res)
  }));
}
