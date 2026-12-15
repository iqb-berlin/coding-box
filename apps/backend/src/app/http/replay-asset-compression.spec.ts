import { Controller, Get, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { useReplayAssetCompression } from './replay-asset-compression';

const payload = { units: Array.from({ length: 250 }, (_, responseId) => ({ responseId })) };

@Controller('wsg-admin/workspace/5/coding-job/7')
class SessionController {
  @Get(':resource')
  read() {
    return payload;
  }
}

describe('Replay session transfer', () => {
  let app: INestApplication;
  let url: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ controllers: [SessionController] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    useReplayAssetCompression(app);
    await app.listen(0, '127.0.0.1');
    url = `${await app.getUrl()}/api/wsg-admin/workspace/5/coding-job/7`;
  });

  afterAll(async () => app.close());

  it.each([
    ['replay-session', 'gzip', 'gzip'],
    ['replay-session', 'identity', null],
    ['other', 'gzip', null]
  ])('negotiates %s with Accept-Encoding %s', async (resource, accept, expected) => {
    const response = await fetch(`${url}/${resource}`, { headers: { 'Accept-Encoding': accept as string } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-encoding')).toBe(expected);
    if (expected) expect(response.headers.get('vary')).toContain('Accept-Encoding');
    await expect(response.json()).resolves.toEqual(payload);
  });
});
