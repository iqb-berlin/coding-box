import {
  CanActivate, ExecutionContext, Injectable
} from '@nestjs/common';
import { SESSION_HEADER } from '../../../../../api-dto/browser-session';
import { BrowserSessionService } from './service/browser-session.service';
import { RequestWithRequestId } from '../http/request-id';

const verified = Symbol('verified browser session');

export type BrowserRequest = RequestWithRequestId & {
  [verified]?: Awaited<ReturnType<BrowserSessionService['authenticate']>>;
};

export function accountAuthorization(request: BrowserRequest): string {
  const session = request[verified];
  return session ? `Bearer ${session.access}` : request.headers.authorization ?? '';
}

export function acceptBrowserSession(context: ExecutionContext): boolean {
  const request = context.switchToHttp().getRequest<BrowserRequest>();
  const session = request[verified];
  if (!session) return false;
  const { sub, iss, preferred_username: name } = session.profile;
  request.user = {
    id: session.userId, userId: session.userId, identity: sub, sub, issuer: iss, name
  };
  return true;
}

@Injectable()
export class BrowserSessionGuard implements CanActivate {
  constructor(private readonly sessions: BrowserSessionService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<BrowserRequest>();
    const revision = request.get(SESSION_HEADER);
    // An explicit workspace/replay credential always owns its request, even on failure.
    if (!revision || request.headers.authorization !== undefined) return true;
    const session = await this.sessions.authenticate(request, revision);
    Object.defineProperty(request, verified, { value: session });
    http.getResponse().setHeader('Cache-Control', 'private, no-store');
    return true;
  }
}
