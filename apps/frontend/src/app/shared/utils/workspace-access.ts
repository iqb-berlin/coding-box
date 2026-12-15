import {
  forkJoin, map, Observable, of
} from 'rxjs';
import type { AuthDataDto } from '../../../../../../api-dto/auth-data-dto';
import type { UserService } from '../services/user/user.service';

export interface WorkspaceAccessLike {
  accessLevel?: number | null;
  canCode?: boolean | null;
}

export interface WorkspaceUserAccessLike extends WorkspaceAccessLike {
  id?: number | null;
  userId?: number | null;
}

export function getEffectiveCanCode(user: WorkspaceAccessLike): boolean {
  return user.canCode ?? ((user.accessLevel ?? 0) === 1);
}

export function hasActiveCodingAccess(user: WorkspaceAccessLike): boolean {
  return (user.accessLevel ?? 0) > 0 && getEffectiveCanCode(user);
}

export function hasManagementWorkspaceAccess(user: WorkspaceAccessLike): boolean {
  return (user.accessLevel ?? 0) >= 2;
}

export function hasOnlyPersonalCodingAccess(users: WorkspaceAccessLike[]): boolean {
  return users.some(hasActiveCodingAccess) && !users.some(hasManagementWorkspaceAccess);
}

export function getCurrentUserWorkspaceAccesses(
  workspaceAccesses: WorkspaceUserAccessLike[][],
  userId: number
): WorkspaceUserAccessLike[] {
  return workspaceAccesses.flatMap(users => users.filter(user => (user.id ?? user.userId) === userId));
}

export function hasMinimumWorkspaceAccess(user: WorkspaceAccessLike, minLevel: number): boolean {
  return (user.accessLevel ?? 0) >= minLevel;
}

/** Older servers may not yet include memberships in auth-data. Never keep a
 * rights cache beyond the current auth-data snapshot. */
export function loadCurrentWorkspaceAccess(
  auth: AuthDataDto,
  users: Pick<UserService, 'getUsers'>
): Observable<WorkspaceAccessLike[]> {
  const workspaces = (auth.workspaces || []).filter(w => Number.isInteger(w.id) && w.id > 0);
  if (auth.userId <= 0 || !workspaces.length) return of([]);
  if (workspaces.every(w => Number.isInteger(w.accessLevel) && typeof w.canCode === 'boolean')) {
    return of(workspaces);
  }

  return forkJoin(workspaces.map(workspace => users.getUsers(workspace.id))).pipe(
    map(lists => getCurrentUserWorkspaceAccesses(lists, auth.userId))
  );
}
