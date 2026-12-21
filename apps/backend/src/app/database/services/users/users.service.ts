import {
  Injectable, Logger, BadRequestException, ConflictException, ForbiddenException, NotFoundException
} from '@nestjs/common';
import {
  EntityManager, In, MoreThan, Repository
} from 'typeorm';
import { InjectRepository } from '@nestjs/typeorm';
import { getErrorMessage, getErrorStack } from '../../../utils/error.util';
import type { RequestBody } from '../../../../../../../api-dto/request-contracts';
import { hasSystemAdmin, provisionAccount, VerifiedRole } from './provider-account';
import User from '../../entities/user.entity';
import { UserFullDto } from '../../../../../../../api-dto/user/user-full-dto';
import { CreateUserDto } from '../../../../../../../api-dto/user/create-user-dto';
import WorkspaceUser from '../../entities/workspace_user.entity';
import { JournalService } from '../shared/journal.service';
import { WorkspaceUserInListDto } from '../../../../../../../api-dto/user/workspace-user-in-list-dto';
import {
  assertStudyManagersRemain,
  DEFAULT_WORKSPACE_USER_ACCESS,
  lockUserRows,
  lockWorkspaceUserRows
} from '../workspace/workspace-user-access.util';

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectRepository(User)
    private usersRepository: Repository<User>,
    @InjectRepository(WorkspaceUser)
    private workspaceUserRepository: Repository<WorkspaceUser>
  ) {
  }

  async getAllUsers(workspaceId?: number): Promise<UserFullDto[]> {
    const validUsers = new Set<number>();
    if (workspaceId) {
      const workspaceUsers = await this.workspaceUserRepository.find({
        where: { workspaceId, accessLevel: MoreThan(0) },
        select: { userId: true }
      });
      workspaceUsers.forEach(wsUser => validUsers.add(wsUser.userId));
    }
    const users: User[] = await this.usersRepository.find({ order: { username: 'ASC' } });
    return users
      .filter(user => !workspaceId || validUsers.has(user.id))
      .map(user => ({
        id: user.id,
        username: user.username,
        displayName: this.getDisplayName(user),
        isAdmin: user.isAdmin
      }));
  }

  async getUsersWithWorkspaceAccess(workspaceId?: number): Promise<WorkspaceUserInListDto[]> {
    this.logger.log(`Returning users${workspaceId ? ` for workspaceId: ${workspaceId}` : '.'}`);
    const validUsers = workspaceId ?
      await this.workspaceUserRepository.find({ where: { workspaceId, accessLevel: MoreThan(0) } }) :
      [];
    const validUserMap = new Map(
      validUsers.map(wsUser => [wsUser.userId, {
        accessLevel: wsUser.accessLevel,
        canCode: wsUser.canCode
      }])
    );
    const users = await this.usersRepository.find();
    return users
      .filter(user => !workspaceId || validUserMap.has(user.id))
      .map(user => {
        const workspaceAccess = validUserMap.get(user.id);
        return {
          id: user.id,
          name: user.username,
          username: user.username,
          displayName: this.getDisplayName(user),
          accessLevel: workspaceAccess?.accessLevel || 0, // Default accessLevel is 0 if not found
          canCode: workspaceAccess?.canCode ?? (workspaceAccess?.accessLevel === 1),
          isAdmin: hasSystemAdmin(user)
        };
      });
  }

  async updateUsersAccess(workspaceId: number, users: RequestBody<'UsersController_updateUsersAccess'>, actorUserId?: number): Promise<boolean> {
    this.logger.log('Patch users access rights');
    const normalizedWorkspaceId = Number(workspaceId);
    if (!Number.isInteger(normalizedWorkspaceId) || normalizedWorkspaceId < 1) {
      throw new BadRequestException('Workspace ID must be a positive integer.');
    }

    if (!Array.isArray(users)) {
      throw new BadRequestException('Users access payload must be an array.');
    }

    const seenUserIds = new Set<number>();
    const userIdsToDelete: number[] = [];
    const usersToUpsert: WorkspaceUser[] = [];

    users.forEach(user => {
      const userId = Number(user.id);
      const accessLevel = Number(user.accessLevel ?? 0);

      if (!Number.isInteger(userId) || userId < 1) {
        throw new BadRequestException('User IDs must be positive integers.');
      }
      if (seenUserIds.has(userId)) {
        throw new BadRequestException(`Duplicate user ID in access payload: ${userId}.`);
      }
      if (!Number.isInteger(accessLevel) || accessLevel < 0 || accessLevel > 3) {
        throw new BadRequestException('Access level must be an integer between 0 and 3.');
      }

      seenUserIds.add(userId);

      if (accessLevel <= 0) {
        userIdsToDelete.push(userId);
        return;
      }

      usersToUpsert.push({
        workspaceId: normalizedWorkspaceId,
        userId,
        accessLevel,
        canCode: user.canCode ?? (accessLevel === 1)
      });
    });

    await this.workspaceUserRepository.manager.transaction(async manager => {
      const workspaceUsersRepository = manager.getRepository(WorkspaceUser);
      await lockUserRows(manager, Array.from(seenUserIds));
      const lockedWorkspaceUsers = await lockWorkspaceUserRows(manager, [normalizedWorkspaceId]);

      assertStudyManagersRemain(
        [normalizedWorkspaceId],
        lockedWorkspaceUsers,
        usersToUpsert,
        userIdsToDelete.map(userId => ({
          workspaceId: normalizedWorkspaceId,
          userId
        }))
      );

      if (userIdsToDelete.length > 0) {
        await workspaceUsersRepository.delete({
          workspaceId: normalizedWorkspaceId,
          userId: In(userIdsToDelete)
        });
      }

      if (usersToUpsert.length > 0) {
        await workspaceUsersRepository.upsert(usersToUpsert, ['workspaceId', 'userId']);
      }
      await JournalService.recordAccessChangesInTransaction(
        manager,
        normalizedWorkspaceId,
        lockedWorkspaceUsers,
        [...lockedWorkspaceUsers.filter(entry => !seenUserIds.has(entry.userId)), ...usersToUpsert],
        actorUserId
      );
    });

    return true;
  }

  async assertUsersCanCodeInWorkspace(
    userIds: number[],
    workspaceId: number,
    manager?: EntityManager
  ): Promise<void> {
    const uniqueUserIds = Array.from(new Set(userIds));
    if (uniqueUserIds.length === 0) {
      return;
    }

    const invalidUserId = uniqueUserIds.find(userId => !Number.isInteger(userId) || userId < 1);
    if (invalidUserId !== undefined) {
      throw new BadRequestException('Selected coders must have positive integer IDs.');
    }

    const repository = manager ?
      manager.getRepository(WorkspaceUser) :
      this.workspaceUserRepository;
    const coderRows = await repository.find({
      where: {
        workspaceId,
        userId: In(uniqueUserIds),
        accessLevel: MoreThan(0),
        canCode: true
      },
      select: { userId: true }
    });
    const coderUserIds = new Set(coderRows.map(row => row.userId));
    const missingUserIds = uniqueUserIds.filter(userId => !coderUserIds.has(userId));

    if (missingUserIds.length > 0) {
      throw new BadRequestException(
        `User(s) ${missingUserIds.join(', ')} are not enabled as coders in workspace ${workspaceId}.`
      );
    }
  }

  async canUserCodeInWorkspace(userId: number, workspaceId: number, manager?: EntityManager): Promise<boolean> {
    if (!Number.isInteger(userId) || userId < 1) {
      return false;
    }

    const repository = manager ? manager.getRepository(WorkspaceUser) : this.workspaceUserRepository;
    const workspaceUser = await repository.findOne({
      where: {
        workspaceId,
        userId,
        accessLevel: MoreThan(0),
        canCode: true
      },
      select: { userId: true }
    });

    return !!workspaceUser;
  }

  async canAccessWorkSpace(userId: number, workspaceId: number): Promise<boolean> {
    const wsUser = await this.workspaceUserRepository.findOne({
      where: { userId: userId, workspaceId: workspaceId, accessLevel: MoreThan(0) }
    });
    if (wsUser) return true;
    return this.getUserIsAdmin(userId);
  }

  async getUserAccessLevel(userId: number, workspaceId: number): Promise<number | null> {
    this.logger.log(`Retrieving access level for user ${userId} in workspace ${workspaceId}`);
    const wsUser = await this.workspaceUserRepository.findOne({
      where: { userId: userId, workspaceId: workspaceId }
    });
    return wsUser ? wsUser.accessLevel : null;
  }

  async getUserWorkspaces(userId: number): Promise<number[]> {
    this.logger.log(`Retrieving workspace IDs for user with ID: ${userId}`);
    const workspaces = await this.workspaceUserRepository
      .find({ where: { userId: userId, accessLevel: MoreThan(0) } });
    const workspaceIds = workspaces
      .map(workspace => workspace.workspaceId);
    return workspaceIds || [];
  }

  async findUserByIdentity(id: string): Promise<UserFullDto | null> {
    this.logger.log('Searching for user by identity');
    const user = await this.usersRepository.findOne({ where: { identity: id, issuer: process.env.OIDC_ISSUER ?? '' } });

    if (!user) {
      this.logger.warn('User not found by identity');
      return null;
    }
    this.logger.log(`Returning user with id: ${user.id}`);

    return {
      id: user.id,
      username: user.username,
      isAdmin: hasSystemAdmin(user)
    } as UserFullDto;
  }

  async findUserById(userId: number): Promise<UserFullDto | null> {
    this.logger.log(`Searching for user with id: ${userId}`);
    const user = await this.usersRepository.findOne({ where: { id: userId } });

    if (!user) {
      this.logger.warn(`User with id ${userId} not found.`);
      return null;
    }
    this.logger.log(`Returning user with id: ${user.id}`);

    return {
      id: user.id,
      username: user.username,
      isAdmin: hasSystemAdmin(user)
    } as UserFullDto;
  }

  async updateUser(userId: number, userData: RequestBody<'UserFullDto'>): Promise<UserFullDto> {
    this.logger.log(`Updating user with id: ${userId}`);
    const existingUser = await this.usersRepository.findOne({ where: { id: userId } });
    if (!existingUser) {
      this.logger.warn(`User with id: ${userId} not found.`);
      throw new NotFoundException(`User with id: ${userId} not found.`);
    }
    if (existingUser.adminReviewRequired && userData.isAdmin !== undefined) {
      throw new BadRequestException('Resolve the legacy admin grant before editing local privileges');
    }
    // Only documented write fields may reach persistence; the URL owns the ID.
    const updatedUser = await this.usersRepository.save({
      id: userId,
      ...(userData.username !== undefined ? { username: userData.username } : {}),
      ...(userData.isAdmin !== undefined ? { isAdmin: userData.isAdmin } : {}),
      ...(userData.description !== undefined ? { description: userData.description } : {})
    });
    return updatedUser;
  }

  async assignUserWorkspaces(userId: number, workspaceIds: number[], actorUserId?: number): Promise<boolean> {
    this.logger.log(`Setting workspaces for user with ID: ${userId}`);
    try {
      await this.workspaceUserRepository.manager.transaction(async manager => {
        const workspaceUsersRepository = manager.getRepository(WorkspaceUser);
        await lockUserRows(manager, [userId]);
        const userExists = await manager.getRepository(User).exists({ where: { id: userId } });
        if (!userExists) {
          throw new NotFoundException(`User with id: ${userId} not found.`);
        }
        const existingEntries = await workspaceUsersRepository.find({ where: { userId } });
        const affectedWorkspaceIds = Array.from(new Set([
          ...workspaceIds,
          ...existingEntries.map(entry => entry.workspaceId)
        ]));
        const lockedWorkspaceUsers = await lockWorkspaceUserRows(manager, affectedWorkspaceIds);
        const existingByWorkspaceId = new Map(
          lockedWorkspaceUsers
            .filter(entry => entry.userId === userId)
            .map(entry => [entry.workspaceId, entry])
        );
        const workspaceIdSet = new Set(workspaceIds);
        const entries = workspaceIds.map(workspaceId => {
          const existingEntry = existingByWorkspaceId.get(workspaceId);
          if (existingEntry?.accessLevel != null && existingEntry.accessLevel > 0) {
            return {
              userId,
              workspaceId,
              accessLevel: existingEntry.accessLevel,
              canCode: existingEntry.canCode ?? (existingEntry.accessLevel === 1)
            };
          }

          return {
            userId,
            workspaceId,
            ...DEFAULT_WORKSPACE_USER_ACCESS
          };
        });
        const entriesToDelete = lockedWorkspaceUsers
          .filter(entry => entry.userId === userId && !workspaceIdSet.has(entry.workspaceId));

        assertStudyManagersRemain(
          affectedWorkspaceIds,
          lockedWorkspaceUsers,
          entries,
          entriesToDelete
        );

        if (entriesToDelete.length > 0) {
          this.logger.log(`Existing workspaces found for user ${userId}, deleting...`);
          await workspaceUsersRepository.delete({
            userId,
            workspaceId: In(entriesToDelete.map(entry => entry.workspaceId))
          });
        }

        const saved = entries.length ? await workspaceUsersRepository.save(entries) : [];
        for (const workspaceId of affectedWorkspaceIds) {
          await JournalService.recordAccessChangesInTransaction(
            manager,
            workspaceId,
            lockedWorkspaceUsers.filter(entry => entry.userId === userId && entry.workspaceId === workspaceId),
            entries.filter(entry => entry.workspaceId === workspaceId),
            actorUserId
          );
        }
        return saved;
      });

      this.logger.log(`Workspaces successfully set for user with ID: ${userId}`);
      return true;
    } catch (error) {
      if (error instanceof BadRequestException || error instanceof NotFoundException) {
        throw error;
      }
      this.logger.error(
        `Error setting workspaces for user with ID: ${userId}. Details: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      throw new Error('Failed to set user workspaces');
    }
  }

  async create(user: RequestBody<'CreateUserDto'>): Promise<number> {
    try {
      this.logger.log('Creating a new user');

      const newUser = this.usersRepository.create({
        username: user.username,
        isAdmin: user.isAdmin,
        issuer: user.issuer,
        identity: user.identity,
        ...this.getProfileNames(user)
      });
      const savedUser = await this.usersRepository.save(newUser);

      this.logger.log(`User created successfully with ID: ${savedUser.id}`);
      return savedUser.id;
    } catch (error) {
      this.logger.error('Error creating a new user', getErrorStack(error));
      throw new Error('Failed to create user');
    }
  }

  async createUser(user: RequestBody<'CreateUserDto'>): Promise<number> {
    const existingUser: User | null = await this.usersRepository.findOne({
      where: { username: user.username },
      select: {
        id: true, username: true, issuer: true, identity: true
      }
    });

    this.logger.log('Attempting to create user');

    if (existingUser) {
      if (existingUser.identity !== user.identity || existingUser.issuer !== user.issuer) {
        throw new ConflictException('Username already assigned to another identity');
      }
      this.logger.warn({ event: 'user.already-exists', userId: existingUser.id });
      return existingUser.id;
    }

    const newUser = this.usersRepository.create({
      username: user.username,
      isAdmin: user.isAdmin,
      issuer: user.issuer,
      identity: user.identity,
      ...this.getProfileNames(user)
    });

    await this.usersRepository.save(newUser);

    this.logger.log(`Successfully created user with ID: ${newUser.id}`);
    return newUser.id;
  }

  async getUserIsAdmin(userId: number): Promise<boolean> {
    const user = await this.usersRepository.findOne({
      where: { id: userId },
      select: { isAdmin: true, providerAdminUntil: true }
    });
    if (user) return hasSystemAdmin(user);
    return false;
  }

  async remove(id: number | number[]): Promise<void> {
    this.logger.log(`Deleting user with id: ${id}`);
    await this.deleteUsersWithStudyManagerInvariant(Array.isArray(id) ? id : [id]);
  }

  async removeIds(ids: number[], currentUserId: number): Promise<void> {
    if (!ids || ids.length === 0) {
      throw new BadRequestException('No user IDs were provided for deletion.');
    }

    if (ids.includes(currentUserId)) {
      throw new ForbiddenException('A user cannot delete themselves.');
    }

    const totalUsers = await this.usersRepository.count();
    if (ids.length >= totalUsers) {
      throw new ForbiddenException('All users cannot be deleted at once.');
    }

    await this.deleteUsersWithStudyManagerInvariant(ids);
  }

  private async deleteUsersWithStudyManagerInvariant(userIds: number[]): Promise<void> {
    const uniqueUserIds = Array.from(new Set(userIds));
    if (uniqueUserIds.length === 0) {
      return;
    }

    await this.usersRepository.manager.transaction(async manager => {
      const usersRepository = manager.getRepository(User);
      const workspaceUsersRepository = manager.getRepository(WorkspaceUser);
      await lockUserRows(manager, uniqueUserIds);
      const membershipsToDelete = await workspaceUsersRepository.find({
        where: { userId: In(uniqueUserIds) }
      });
      const affectedWorkspaceIds = Array.from(new Set(
        membershipsToDelete.map(entry => entry.workspaceId)
      ));
      const lockedWorkspaceUsers = await lockWorkspaceUserRows(manager, affectedWorkspaceIds);
      const userIdSet = new Set(uniqueUserIds);
      const lockedMembershipsToDelete = lockedWorkspaceUsers
        .filter(entry => userIdSet.has(entry.userId));
      const affectedManagerWorkspaceIds = Array.from(new Set(
        lockedMembershipsToDelete
          .filter(entry => entry.accessLevel === 3)
          .map(entry => entry.workspaceId)
      ));

      assertStudyManagersRemain(
        affectedManagerWorkspaceIds,
        lockedWorkspaceUsers,
        [],
        lockedMembershipsToDelete
      );

      await usersRepository.delete(uniqueUserIds);
    });
  }

  async createOidcProviderUser(user: CreateUserDto, role?: VerifiedRole): Promise<number> {
    return this.provision(user, 'oidc', role);
  }

  async syncKeycloakUser(user: CreateUserDto, manager?: EntityManager): Promise<number> {
    return this.provision(user, 'keycloak', undefined, manager);
  }

  private async provision(user: CreateUserDto, source: string, role?: VerifiedRole, manager?: EntityManager): Promise<number> {
    const run = (transaction: EntityManager) => provisionAccount(transaction, user, role);
    const result = await (manager ? run(manager) : this.usersRepository.manager.transaction(run));
    if (result.change) this.logger.log({ event: `user.${source}.${result.change}`, userId: result.id });
    return result.id;
  }

  async sessionAccount(issuer: string, identity: string): Promise<User | null> {
    return this.usersRepository.findOne({ where: { issuer, identity } });
  }

  async revokeSessions(id: number): Promise<void> {
    const result = await this.usersRepository.increment({ id }, 'sessionVersion', 1);
    if (!result.affected) throw new NotFoundException('User not found');
  }

  private getProfileNames(user: CreateUserDto): Pick<User, 'firstName' | 'lastName'> {
    return {
      ...(typeof user.firstName === 'string' ? { firstName: user.firstName.trim() } : {}),
      ...(typeof user.lastName === 'string' ? { lastName: user.lastName.trim() } : {})
    };
  }

  private getDisplayName(user: User): string {
    return [user.firstName?.trim(), user.lastName?.trim()].filter(Boolean).join(' ');
  }

  async createKeycloakUser(keycloakUser: CreateUserDto): Promise<number> {
    return this.syncKeycloakUser(keycloakUser);
  }
}
