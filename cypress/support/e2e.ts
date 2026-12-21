import { activeLogin, stubSession } from '../support/browser-session';

interface WorkspaceStubOptions {
  workspaceId: number;
  userId?: number;
  identity?: string;
  workspaceName?: string;
  isAdmin?: boolean;
  accessLevel?: number;
}

Cypress.Commands.add(
  'mockKeycloakAuthentication',
  (identity = 'e2e-user', roles = ['admin']) => {
    cy.on('window:before:load', win => {
      win.localStorage.setItem(activeLogin, identity);
    });
    stubSession(identity, { realm_access: { roles } });
  }
);

Cypress.Commands.add(
  'stubWorkspace',
  ({
    workspaceId,
    userId = 2,
    identity = 'e2e-user',
    workspaceName = 'E2E Workspace',
    isAdmin = true,
    accessLevel
  }: WorkspaceStubOptions) => {
    cy.intercept('GET', '**/api/admin/logo/settings', {
      statusCode: 404,
      body: {}
    });
    cy.intercept('GET', '**/api/legal-notice', { body: { html: '', isDefault: true } });
    cy.intercept('GET', '**/api/system-notifications/active', { body: [] });
    cy.intercept('GET', `**/api/auth-data?identity=${identity}`, {
      body: {
        userId,
        userName: identity,
        email: `${identity}@example.org`,
        firstName: 'E2E',
        lastName: 'User',
        isAdmin,
        workspaces: [{ id: workspaceId, name: workspaceName }]
      }
    }).as('authData');
    cy.intercept('GET', `**/api/admin/workspace/${workspaceId}/export/sqlite/available`, { body: {} });
    cy.intercept('GET', `**/api/admin/users/access/${workspaceId}`, {
      body: accessLevel === undefined ? [] : [{ id: userId, accessLevel, canCode: accessLevel === 1 }]
    });
    cy.intercept(
      'GET',
      `**/api/wsg-admin/workspace/${workspaceId}/coding-job*`,
      {
        body: {
          data: [],
          total: 0,
          page: 1,
          limit: 1
        }
      }
    );
    cy.intercept(
      'GET',
      `**/api/workspace/${workspaceId}/settings/auth-session-idle-timeout-minutes`,
      { body: 30 }
    );
    cy.intercept('GET', `**/api/admin/workspace/${workspaceId}/coding/export-missings-profiles`, {
      body: []
    });
    cy.intercept('GET', `**/api/admin/workspace/${workspaceId}/coding/freshness`, {
      body: { workspaceId, currentRevision: 0, items: [] }
    });
    cy.intercept(
      'GET',
      `**/api/admin/workspace/${workspaceId}/responses/geogebra-existence`,
      { body: false }
    );
  }
);

declare global {
  namespace Cypress {
    interface Chainable {
      mockKeycloakAuthentication(identity?: string, roles?: string[]): Chainable<void>;
      stubWorkspace(options: WorkspaceStubOptions): Chainable<void>;
    }
  }
}

export {};
