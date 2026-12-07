/**
 * Utility functions for generating Replay URLs
 * Centralized to ensure consistent URL format across the application
 */

export interface ReplayUrlParams {
  serverUrl: string;
  loginName: string;
  loginCode: string;
  loginGroup: string;
  bookletId: string;
  unitId: string;
  variablePage: string;
  variableAnchor: string;
  variableId?: string;
  authToken: string;
  workspaceId?: number | string;
}

/**
 * Generates a replay URL with proper encoding
 * URL Format: {serverUrl}/#/replay/{loginName}@{loginCode}@{loginGroup}@{bookletId}/{unitId}/{variablePage}/{variableAnchor}?workspaceId={workspaceId}
 * External replay URLs may additionally include auth={authToken}.
 *
 * @param params - The parameters needed to build the replay URL
 * @returns The complete replay URL or empty string if required params are missing
 */
export function generateReplayUrl(params: ReplayUrlParams): string {
  const {
    serverUrl,
    loginName,
    loginCode,
    loginGroup,
    bookletId,
    unitId,
    variablePage,
    variableAnchor,
    authToken,
    workspaceId
  } = params;

  const encodedLoginName = encodeURIComponent(loginName);
  const encodedLoginCode = encodeURIComponent(loginCode);
  const encodedLoginGroup = encodeURIComponent(loginGroup || '');
  const encodedBookletId = encodeURIComponent(bookletId);
  const encodedUnitId = encodeURIComponent(unitId);
  const encodedVariablePage = encodeURIComponent(variablePage || '0');
  const encodedVariableAnchor = encodeURIComponent(variableAnchor);
  const queryParams = new URLSearchParams();
  if (authToken) {
    queryParams.set('auth', authToken);
  }
  if (workspaceId) {
    queryParams.set('workspaceId', String(workspaceId));
  }
  if (params.variableId && params.variableId !== variableAnchor) {
    queryParams.set('variableId', params.variableId);
  }
  const query = queryParams.toString();

  return `${serverUrl}/#/replay/${encodedLoginName}@${encodedLoginCode}@${encodedLoginGroup}@${encodedBookletId}/${encodedUnitId}/${encodedVariablePage}/${encodedVariableAnchor}${query ? `?${query}` : ''}`;
}

/**
 * Generates a replay URL from a Request object (extracts serverUrl from request)
 *
 * @param req - Express Request object
 * @param params - The parameters needed to build the replay URL (without serverUrl)
 * @returns The complete replay URL
 */
export function generateReplayUrlFromRequest(
  req: { protocol: string; get: (name: string) => string | undefined },
  params: Omit<ReplayUrlParams, 'serverUrl'>
): string {
  // Use x-forwarded-proto header if present (set by reverse proxy) to ensure
  // HTTPS URLs are generated when the app is behind a proxy, preventing mixed content errors
  const protocol = req.get('x-forwarded-proto') || req.protocol;
  const serverUrl = `${protocol}://${req.get('host')}`;
  return generateReplayUrl({ ...params, serverUrl });
}
