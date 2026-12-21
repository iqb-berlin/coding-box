import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import User from '../../entities/user.entity';
import { UsersService } from './users.service';

const withPostgres = process.env.KAPPA_QUERY_TEST_DATABASE_URL ? describe : describe.skip;

withPostgres('OIDC identity and role synchronization in PostgreSQL', () => {
  const schema = `oidc_${randomUUID().replace(/-/g, '')}`;
  const source = new DataSource({
    type: 'postgres',
    url: process.env.KAPPA_QUERY_TEST_DATABASE_URL,
    schema,
    entities: [User],
    synchronize: false
  });
  const repository = source.getRepository(User);
  const service = new UsersService(repository, {} as never);
  const profile = { issuer: 'issuer', identity: 'subject', username: 'name' };

  beforeAll(async () => {
    await source.initialize();
    await source.query(`CREATE SCHEMA "${schema}"`);
    await source.query(`CREATE TABLE "${schema}"."user" (
      id serial PRIMARY KEY, username text UNIQUE, issuer text, identity text,
      "isAdmin" boolean NOT NULL, provider_issued_at integer, provider_admin_until timestamptz,
      session_version integer DEFAULT 0, admin_review_required boolean DEFAULT false,
      first_name text, last_name text, UNIQUE (issuer,identity))`);
  });

  afterAll(async () => {
    if (!source.isInitialized) return;
    await source.query(`DROP SCHEMA "${schema}" CASCADE`);
    await source.destroy();
  });

  it('serializes first login and import and retains the numeric ID on rename', async () => {
    const ids = await Promise.all(Array.from({ length: 10 }, (_, n) => (
      n % 2 ? service.syncKeycloakUser(profile) : service.createOidcProviderUser(profile)
    )));
    expect(new Set(ids).size).toBe(1);
    expect(await repository.count()).toBe(1);
    await expect(service.createOidcProviderUser({ ...profile, username: 'renamed' })).resolves.toBe(ids[0]);
    await expect(service.createOidcProviderUser({ ...profile, username: '' })).resolves.toBe(ids[0]);
    await expect(service.syncKeycloakUser({ ...profile, username: 'renamed', issuer: 'other' })).rejects.toThrow(ConflictException);
    await expect(service.createOidcProviderUser({ ...profile, username: 'renamed', identity: 'different' })).rejects.toThrow(ConflictException);
    expect(await repository.findOneByOrFail({ id: ids[0] })).toMatchObject({
      username: 'renamed', identity: 'subject', issuer: 'issuer', isAdmin: false
    });
  });

  it('limits inherited rights to five minutes, applies revocation and rejects stale re-grants', async () => {
    const user = { ...profile, identity: 'rights', username: 'rights' };
    const now = Math.floor(Date.now() / 1000);
    const observe = (issuedAt: number, admin: boolean) => service.createOidcProviderUser(user, {
      issuedAt, admin, expiresAt: issuedAt + 3600
    });
    const id = await observe(now - 301, true);
    await expect(service.getUserIsAdmin(id)).resolves.toBe(false);
    await observe(now - 10, true);
    await expect(service.getUserIsAdmin(id)).resolves.toBe(true);
    expect((await repository.findOneByOrFail({ id })).providerAdminUntil).toEqual(new Date((now + 290) * 1000));
    await observe(now - 5, false);
    await observe(now - 10, true);
    await observe(now - 5, true);
    await expect(service.getUserIsAdmin(id)).resolves.toBe(false);
    await observe(now - 3, true);
    await expect(service.getUserIsAdmin(id)).resolves.toBe(true);
    await repository.update(id, { isAdmin: true });
    await observe(now, false);
    await expect(service.getUserIsAdmin(id)).resolves.toBe(true);
    await service.revokeSessions(id);
    expect(await repository.findOneByOrFail({ id })).toMatchObject({ sessionVersion: 1, providerAdminUntil: null });
  });
});
