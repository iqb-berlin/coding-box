import { BadRequestException, ConflictException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { CreateUserDto } from '../../../../../../../api-dto/user/create-user-dto';
import User from '../../entities/user.entity';

export const ADMIN_VALIDITY_SECONDS = 300;

export interface VerifiedRole {
  issuedAt: number;
  expiresAt: number;
  admin: boolean;
}

export function hasSystemAdmin(user: User): boolean {
  return user.isAdmin || !!(user.providerAdminUntil && user.providerAdminUntil.getTime() > Date.now());
}

function roleChanges(existing: User | null, role?: VerifiedRole): Partial<User> {
  if (!role) return {};
  const { issuedAt, expiresAt, admin } = role;
  const previous = existing?.providerIssuedAt ?? -1;
  // A denial wins a tie. Replaying a signed token cannot extend its original deadline.
  if (issuedAt < previous || (issuedAt === previous && (admin || !existing?.providerAdminUntil))) return {};
  const until = Math.min(issuedAt + ADMIN_VALIDITY_SECONDS, expiresAt) * 1000;
  return {
    providerIssuedAt: issuedAt,
    providerAdminUntil: admin && until > Date.now() ? new Date(until) : null
  };
}

export async function provisionAccount(
  manager: EntityManager, profile: CreateUserDto, role?: VerifiedRole
): Promise<{ id: number; change?: 'created' | 'updated' }> {
  const { issuer, identity } = binding(profile);
  const repository = manager.getRepository(User);
  await manager.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [issuer, identity]);
  const existing = await repository.findOne({ where: { issuer, identity }, lock: { mode: 'pessimistic_write' } });
  if (existing && isOlder(existing, role)) return { id: existing.id };
  const username = profile.username?.trim() || existing?.username;
  if (!username) throw new BadRequestException('New provider user requires a username');
  if (username !== existing?.username) {
    await manager.query('SELECT pg_advisory_xact_lock(774020254, hashtext($1))', [username]);
    if (await repository.findOne({ where: { username } })) {
      throw new ConflictException('Provider username is already bound to another identity');
    }
  }

  const fields: Partial<User> = roleChanges(existing, role);
  if (username !== existing?.username) fields.username = username;
  for (const key of ['firstName', 'lastName'] as const) {
    const value = profile[key]?.trim();
    if (value !== undefined && value !== existing?.[key]) fields[key] = value;
  }
  if (!existing) {
    const created = await repository.save(repository.create({
      ...fields, identity, issuer, isAdmin: false
    }));
    return { id: created.id, change: 'created' };
  }
  if (!Object.keys(fields).length) return { id: existing.id };
  await repository.update({ id: existing.id }, fields);
  return { id: existing.id, change: 'updated' };
}

function isOlder(existing: User, role?: VerifiedRole): boolean {
  return !!role && role.issuedAt < (existing.providerIssuedAt ?? -1);
}

function binding({ issuer, identity }: CreateUserDto): { issuer: string; identity: string } {
  if (!issuer || !identity || issuer.trim() !== issuer || identity.trim() !== identity) {
    throw new BadRequestException('Provider user requires a subject and issuer');
  }
  return { issuer, identity };
}
