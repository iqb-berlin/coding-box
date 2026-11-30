import {
  Injectable, Logger, BadRequestException, ConflictException, ForbiddenException, NotFoundException
} from '@nestjs/common';
import {
  EntityManager, In, MoreThan, Repository
} from 'typeorm';
import { InjectRepository } from '@nestjs/typeorm';
import { getErrorMessage, getErrorStack } from '../../../utils/error.util';
import type { RequestBody } from '../../../../../../../api-dto/request-contracts';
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
          isAdmin: user.isAdmin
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
    const user = await this.usersRepository.findOne({
      where: { id: userId, isAdmin: true }
    });
    return !!user;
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
    const [user, duplicate] = await this.usersRepository.find({ where: { identity: id }, take: 2 });
    if (duplicate) throw new ConflictException('Subject is bound to multiple accounts');

    if (!user) {
      this.logger.warn('User not found by identity');
      return null;
    }
    this.logger.log(`Returning user with id: ${user.id}`);

    return {
      id: user.id,
      username: user.username,
      isAdmin: user.isAdmin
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
      isAdmin: user.isAdmin
    } as UserFullDto;
  }

  async updateUser(userId: number, userData: RequestBody<'UserFullDto'>): Promise<UserFullDto> {
    this.logger.log(`Updating user with id: ${userId}`);
    const existingUser = await this.usersRepository.findOne({ where: { id: userId } });
    if (!existingUser) {
      this.logger.warn(`User with id: ${userId} not found.`);
      throw new NotFoundException(`User with id: ${userId} not found.`);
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
          if (existingEntry && existingEntry.accessLevel > 0) {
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
      select: { id: true, username: true } // Fetch only the needed fields for validation
    });

    this.logger.log('Attempting to create user');

    if (existingUser) {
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
      select: { isAdmin: true }
    });
    if (user) return user.isAdmin;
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

  async createOidcProviderUser(oidcPdUser: CreateUserDto): Promise<number> {
    return this.provisionProviderUser(oidcPdUser, 'oidc');
  }

  async syncKeycloakUser(keycloakUser: CreateUserDto, manager?: EntityManager): Promise<number> {
    return this.provisionProviderUser(keycloakUser, 'keycloak', manager?.getRepository(User));
  }

  private validateProviderIdentity({ identity, issuer }: CreateUserDto): void {
    if (typeof identity !== 'string' || !identity || identity !== identity.trim() ||
        typeof issuer !== 'string' || !issuer || issuer !== issuer.trim()) {
      throw new BadRequestException('Provider user requires a subject and issuer.');
    }
  }

  private async provisionProviderUser(
    user: CreateUserDto,
    source: 'oidc' | 'keycloak',
    repository = this.usersRepository,
    locked = false
  ): Promise<number> {
    const { identity, issuer, isAdmin = false } = user;
    this.validateProviderIdentity(user);
    const [existingUser, duplicate] = await repository.find({
      where: { identity, issuer },
      select: {
        id: true, username: true, identity: true, issuer: true, isAdmin: true, firstName: true, lastName: true
      },
      take: 2
    });
    if (duplicate) throw new ConflictException('Provider identity is bound to multiple accounts');

    const suppliedUsername = typeof user.username === 'string' ? user.username.trim() : '';
    const username = suppliedUsername || (source === 'oidc' ? existingUser?.username : undefined);
    if (!username) throw new BadRequestException('New provider user requires a username.');
    const usernameChanged = existingUser?.username !== username;
    if (usernameChanged && !locked) {
      return repository.manager.transaction(async manager => {
        // Import and first login must serialize creation of the same identity.
        if (manager.connection.options.type === 'postgres') {
          await manager.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [issuer, identity]);
          // Serialize provider claims of a username even when their identities differ.
          await manager.query('SELECT pg_advisory_xact_lock(774020254, hashtext($1))', [username]);
        }
        return this.provisionProviderUser(user, source, manager.getRepository(User), true);
      });
    }

    if (usernameChanged) {
      const sameName = await repository.findOne({ where: { username } });
      if (sameName && sameName.id !== existingUser?.id) {
        throw new ConflictException('Provider username is already bound to another identity');
      }
    }

    if (existingUser) {
      const updatedFields = this.getProviderUserUpdates(existingUser, { ...user, username });
      if (Object.keys(updatedFields).length > 0) {
        await repository.update({ id: existingUser.id }, updatedFields);
        this.logger.log({ event: `user.${source}.updated`, userId: existingUser.id });
      }

      return existingUser.id;
    }
    const newUser = repository.create({
      username,
      identity,
      issuer,
      isAdmin: !!isAdmin,
      ...this.getProfileNames(user)
    });
    await repository.save(newUser);

    this.logger.log({ event: `user.${source}.created`, userId: newUser.id });

    return newUser.id;
  }

  private getProviderUserUpdates(existingUser: User, user: CreateUserDto): Partial<User> {
    const updatedFields: Partial<User> = {};
    const profileNames = this.getProfileNames(user);
    if (profileNames.firstName !== undefined && existingUser.firstName !== profileNames.firstName) {
      updatedFields.firstName = profileNames.firstName;
    }
    if (profileNames.lastName !== undefined && existingUser.lastName !== profileNames.lastName) {
      updatedFields.lastName = profileNames.lastName;
    }
    if (user.username && existingUser.username !== user.username) updatedFields.username = user.username;
    const nextIsAdmin = existingUser.isAdmin || !!user.isAdmin;
    if (existingUser.isAdmin !== nextIsAdmin) updatedFields.isAdmin = nextIsAdmin;
    return updatedFields;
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
