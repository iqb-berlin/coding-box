import {
  createCipheriv, createDecipheriv, createHash, createHmac, randomBytes
} from 'node:crypto';
import { AuthFailureException } from '../auth-failure.exception';

function seal(key: Buffer, context: string, value: Buffer): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(value), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64url');
}

function unseal(key: Buffer, context: string, encoded: string): Buffer {
  try {
    const data = Buffer.from(encoded, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
  } catch {
    throw new AuthFailureException('session-invalid');
  }
}

/** Separate keys for the browser envelope and the server-side token record. */
export class BrowserSessionCipher {
  private readonly cookieKey: Buffer;
  private readonly recordKey: Buffer;

  constructor(root: string) {
    if (!root) throw new AuthFailureException('configuration-error');
    this.cookieKey = createHmac('sha256', root).update('kodierbox/oidc/cookie/v1').digest();
    this.recordKey = createHmac('sha256', root).update('kodierbox/oidc/record/v1').digest();
  }

  issue(revision: string): { cookie: string; key: string } {
    const id = randomBytes(32);
    return { cookie: seal(this.cookieKey, revision, id), key: this.storageKey(id) };
  }

  lookup(cookie: string, revision: string): string {
    if (!/^[\w-]{80}$/.test(cookie)) throw new AuthFailureException('session-invalid');
    return this.storageKey(unseal(this.cookieKey, revision, cookie));
  }

  private storageKey(id: Buffer): string {
    return `oidc:session:${createHash('sha256').update(id).digest('hex')}`;
  }

  encode(key: string, record: object): string {
    return seal(this.recordKey, key, Buffer.from(JSON.stringify(record)));
  }

  decode<T>(key: string, value: string): T {
    return JSON.parse(unseal(this.recordKey, key, value).toString('utf8'));
  }
}
