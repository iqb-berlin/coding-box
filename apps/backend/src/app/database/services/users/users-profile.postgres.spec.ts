import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import User from '../../entities/user.entity';
import Workspace from '../../entities/workspace.entity';
import WorkspaceUser from '../../entities/workspace_user.entity';
import { UsersService } from './users.service';

const describePostgres = process.env.POSTGRES_INTEGRATION_TESTS === 'true' ? describe : describe.skip;

describePostgres('OIDC profile name persistence in PostgreSQL', () => {
  const identity = randomUUID();
  const directoryIssuer = `https://issuer.example/${identity}`;
  const legacyProfile = {
    username: `ada-${identity}`, identity, issuer: 'https://issuer.example', isAdmin: false
  };
  let database: DataSource;
  let service: UsersService;

  beforeAll(async () => {
    database = await new DataSource({
      type: 'postgres',
      host: process.env.POSTGRES_HOST,
      port: Number(process.env.POSTGRES_PORT || 5432),
      username: process.env.POSTGRES_USER,
      password: process.env.POSTGRES_PASSWORD,
      database: process.env.POSTGRES_DB,
      entities: [User, WorkspaceUser, Workspace],
      synchronize: false
    }).initialize();
    service = new UsersService(database.getRepository(User), database.getRepository(WorkspaceUser));
  });

  afterEach(async () => {
    await database.getRepository(User).delete([{ issuer: directoryIssuer }, { issuer: `${directoryIssuer}/other` }]);
  });

  afterAll(async () => {
    if (database?.isInitialized) {
      try {
        await database.getRepository(User).delete({ identity, issuer: legacyProfile.issuer });
      } finally {
        await database.destroy();
      }
    }
  });

  it('imports a person before login and reuses its ID on the first login and subsequent imports', async () => {
    const profile = {
      username: `new-${identity}`, identity, issuer: directoryIssuer, isAdmin: false
    };
    const id = await service.syncKeycloakUser({ ...profile, firstName: 'Ada' });
    expect((await service.getAllUsers()).filter(entry => entry.id === id)).toEqual([
      {
        id, username: profile.username, isAdmin: false, displayName: 'Ada'
      }
    ]);
    await expect(service.createOidcProviderUser(profile)).resolves.toBe(id);
    await expect(service.syncKeycloakUser({ ...profile, username: `renamed-${identity}` })).resolves.toBe(id);
    expect(await database.getRepository(User).countBy({ issuer: directoryIssuer })).toBe(1);
  });

  it.each([
    { identity: 'replacement-subject', issuer: directoryIssuer },
    { identity, issuer: `${directoryIssuer}/other` }
  ])('keeps the original account when a different identity uses its username', async replacement => {
    const original = {
      username: `same-${identity}`, identity, issuer: directoryIssuer
    };
    const id = await service.syncKeycloakUser(original);
    await service.createOidcProviderUser({ ...original, isAdmin: true });
    const collision = { ...original, ...replacement };
    await expect(service.syncKeycloakUser(collision)).rejects.toThrow('already bound');
    await expect(service.createOidcProviderUser(collision)).rejects.toThrow('already bound');
    await expect(database.getRepository(User).findOneByOrFail({ id })).resolves.toMatchObject({
      ...original, isAdmin: true
    });
    await expect(service.createOidcProviderUser(original)).resolves.toBe(id);
    expect(await database.getRepository(User).countBy({ issuer: directoryIssuer })).toBe(1);
  });

  it('rejects an identity already associated with multiple local accounts', async () => {
    const duplicate = { identity, issuer: directoryIssuer };
    const repository = database.getRepository(User);
    await repository.save([
      { ...duplicate, username: `one-${identity}`, isAdmin: false },
      { ...duplicate, username: `two-${identity}`, isAdmin: true }
    ]);
    await expect(service.createOidcProviderUser({ ...duplicate, username: `one-${identity}` })).rejects.toThrow('multiple accounts');
  });

  it('fills a legacy account on authentication and exposes refreshed names after reloading from storage', async () => {
    const user = await database.getRepository(User).save({ ...legacyProfile });
    const listedProfiles = async () => (await service.getAllUsers()).filter(entry => entry.username === legacyProfile.username);
    const listedUser = { id: user.id, username: legacyProfile.username, isAdmin: false };
    await expect(listedProfiles()).resolves.toEqual([{ ...listedUser, displayName: '' }]);

    await expect(service.createOidcProviderUser({ ...legacyProfile, firstName: 'Ada', lastName: 'Lovelace' }))
      .resolves.toBe(user.id);
    await expect(service.createOidcProviderUser({ ...legacyProfile, username: undefined })).resolves.toBe(user.id);
    await expect(database.getRepository(User).findOneByOrFail({ id: user.id })).resolves.toMatchObject({
      firstName: 'Ada', lastName: 'Lovelace'
    });
    await expect(listedProfiles()).resolves.toEqual([{ ...listedUser, displayName: 'Ada Lovelace' }]);

    await service.createOidcProviderUser({ ...legacyProfile, lastName: 'Byron' });
    await service.createOidcProviderUser(legacyProfile);
    await expect(listedProfiles()).resolves.toEqual([{ ...listedUser, displayName: 'Ada Byron' }]);
  });
});
