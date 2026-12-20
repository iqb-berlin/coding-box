import { JwtPayload } from 'jwt-decode';
import * as jwt from 'jwt-decode';

/**
 * Validates a JWT token
 * @param token The token to validate
 * @param workspaceId The workspace requested by the replay, when known
 * @returns An object indicating if the token is valid and the error type if it's not
 */
export function validateToken(token: string, workspaceId?: number): { isValid: boolean; errorType?: 'token_expired' | 'token_invalid' } {
  if (!token) {
    return { isValid: false, errorType: 'token_invalid' };
  }

  try {
    const decoded: JwtPayload & { workspace: string } = jwt.jwtDecode(token);
    const currentTime = Math.floor(Date.now() / 1000);
    if (decoded.exp && decoded.exp < currentTime) {
      return { isValid: false, errorType: 'token_expired' };
    }
    if (!decoded.workspace || (workspaceId !== undefined && Number(decoded.workspace) !== workspaceId)) {
      return { isValid: false, errorType: 'token_invalid' };
    }
    return { isValid: true };
  } catch (error) {
    return { isValid: false, errorType: 'token_invalid' };
  }
}

/**
 * Validates if a string is a valid test person identifier
 * @param testperson The test person identifier to validate
 * @returns True if the test person identifier is valid, false otherwise
 */
export function isTestperson(testperson: string): boolean {
  const parts = testperson.split('@');
  // Support both old format (3 parts: login@code@booklet) and new format (4 parts: login@code@group@booklet)
  if (parts.length !== 3 && parts.length !== 4) return false;

  // At least 2 parts must have values (not empty strings)
  const nonEmptyParts = parts.filter(part => part.trim() !== '');
  return nonEmptyParts.length >= 2;
}
/**
 * Normalizes a test person identifier to the standard 3-part format (login@code@booklet).
 * If a 4-part identifier (login@code@group@booklet) is provided, the group portion is removed.
 * @param testperson The test person identifier to normalize
 * @returns The normalized test person identifier
 */
export function normalizeTestperson(testperson: string): string {
  const parts = testperson.split('@');
  if (parts.length === 4) {
    return `${parts[0]}@${parts[1]}@${parts[3]}`; // login@code@booklet
  }
  return testperson; // assume 3 parts is already normalized
}
