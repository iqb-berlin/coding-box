import type { INestApplication } from '@nestjs/common';
import compression from 'compression';

export function useReplayAssetCompression(app: INestApplication): void {
  app.use(/^\/api\/wsg-admin\/workspace\/\d+\/coding-job\/\d+\/replay-session\/?$/i, compression({
    level: 5,
    filter: (req, res) => req.method === 'GET' && res.statusCode === 200 && compression.filter(req, res)
  }));
  app.use(/^\/api\/admin\/workspace\/\d+\/(?:replay-assets|player)\/[^/]+\/?$/i, compression({
    filter: (req, res) => res.statusCode === 200 && compression.filter(req, res)
  }));
}
