import { activeLogin, browserSession, stubSession } from '../support/browser-session';

const identity = 'account-user';
const route = '/workspace-admin/12/coding/my-jobs?filter=open';
const encode = (claims: object) =>
  Cypress.Buffer.from(JSON.stringify(claims))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const fixtureToken = (claims: object) =>
  `header.${encode({ ...claims, exp: Math.floor(Date.now() / 1000) + 3600 })}.signature`;
const login = (storage: Storage): void => {
  storage.setItem(activeLogin, 'session');
};

// Use a second document as in my-account.cy.ts so the browser delivers actual storage events.
function changeInSibling(write: (storage: Storage) => void): void {
  cy.window().then((win) => {
    const sibling = win.document.createElement('iframe');
    win.document.body.appendChild(sibling);
    write(sibling.contentWindow!.localStorage);
    sibling.remove();
  });
}

describe('Account actions and session changes in other tabs', () => {
  beforeEach(() => {
    cy.stubWorkspace({ workspaceId: 12, identity });
    stubSession(identity);
  });

  function holdProfileCallback(): () => void {
    let entered = false;
    let proceed!: () => void;
    const gate = new Cypress.Promise<void>((resolve) => {
      proceed = resolve;
    });
    cy.intercept('POST', '**/api/auth/exchange', (req) => {
      entered = true;
      return gate.then(() =>
        req.reply({
          ...browserSession(identity, 'delayed'),
          accountActionResult: { action: 'UPDATE_PROFILE', status: 'success' }
        })
      );
    }).as('exchange');
    cy.visit('/?auth_code=delayed#' + route, {
      onBeforeLoad(win) {
        login(win.localStorage);
        win.sessionStorage.setItem('oidc_login_verifier', 'v'.repeat(43));
      }
    });
    cy.wrap(null).should(() => expect(entered).to.eq(true));
    return () => proceed();
  }

  it('keeps the newer login and drops the stale return route when a profile callback finishes late', () => {
    const proceed = holdProfileCallback();
    changeInSibling((store) => {
      store.setItem('coding-box-login-revision', 'new-login');
      store.setItem(activeLogin, 'new-session');
    });
    cy.then(proceed);
    cy.wait('@exchange');
    cy.wait('@authData');
    cy.location('search').should('eq', '');
    cy.location('hash').should('eq', '#/home');
    cy.window().should((win) => expect(win.localStorage.getItem(activeLogin)).to.eq('new-session'));
    cy.get('.workspace-list').should('be.visible');
    cy.get('mat-snack-bar-container, .auth-login-failed').should('not.exist');
  });

  it('keeps an explicit logout in effect when a profile callback finishes late', () => {
    const proceed = holdProfileCallback();
    changeInSibling((store) => {
      store.removeItem(activeLogin);
      store.setItem('coding-box-explicit-logout', 'logout1');
    });
    cy.window().should((win) => expect(win.sessionStorage.getItem('coding-box-explicit-logout')).to.eq('logout1'));
    cy.get('.login-button').should('be.visible');
    cy.window().then((win) => {
      cy.spy(win.history, 'replaceState').as('removeCallback');
      proceed();
    });
    cy.wait('@exchange');
    cy.get('@removeCallback').should('have.been.called');
    cy.location('search').should('eq', '');
    cy.window().then((win) => {
      expect(win.localStorage.getItem(activeLogin), 'still signed out').to.eq(null);
      expect(win.localStorage.getItem(activeLogin)).to.eq(null);
    });
    cy.get('.login-button').should('be.visible');
    cy.get('coding-box-user-menu, .auth-login-failed').should('not.exist');
  });

  it('starts the requested workspace if a sibling finishes refreshing first', () => {
    let entered = false;
    let proceed!: () => void;
    const gate = new Cypress.Promise<void>((resolve) => {
      proceed = resolve;
    });
    cy.intercept('POST', '**/api/auth/session', (req) => {
      entered = true;
      return gate.then(() => req.reply(browserSession(identity)));
    }).as('delayedRefresh');
    cy.visit('/#' + route, {
      onBeforeLoad(win) {
        win.localStorage.setItem(activeLogin, 'session');
      }
    });
    cy.wrap(null).should(() => expect(entered).to.eq(true));
    changeInSibling(login);
    cy.then(() => proceed());
    cy.wait('@delayedRefresh');
    cy.wait('@authData');
    cy.location('hash').should('eq', '#' + route);
    cy.get('coding-box-my-coding-jobs').should('be.visible');
  });

  for (const callback of ['auth_code=old-code', 'error=authentication_failed']) {
    it('discards a callback on return after logout and another login, ' + callback, () => {
      cy.intercept('POST', '**/api/auth/exchange', { statusCode: 400 }).as('staleExchange');
      cy.visit('/?' + callback + '#' + route, {
        onBeforeLoad(win) {
          win.sessionStorage.setItem('oidc_login_verifier', 'v'.repeat(43));
          win.sessionStorage.setItem('coding-box-login-revision', 'previous');
          win.localStorage.setItem('coding-box-explicit-logout', 'logout');
          win.localStorage.setItem('coding-box-login-revision', 'current');
          login(win.localStorage);
        }
      });
      cy.wait('@authData');
      cy.get('.workspace-list').should('be.visible');
      cy.location('search').should('eq', '');
      cy.location('hash').should('eq', '#/home');
      cy.get('@staleExchange.all').should('have.length', 0);
      cy.get('mat-snack-bar-container, .auth-login-failed').should('not.exist');
    });
  }

  it('resumes bootstrap when another tab recovers from a refresh outage', () => {
    cy.intercept('POST', '**/api/auth/session', { statusCode: 503, body: { code: 'provider-unavailable' } });
    cy.visit('/#/home', {
      onBeforeLoad(win) {
        win.localStorage.setItem(activeLogin, 'unavailable');
      }
    });
    cy.get('.auth-refresh-unavailable').should('be.visible');
    stubSession(identity);
    changeInSibling(login);
    cy.wait('@authData');
    cy.get('.workspace-list').should('be.visible');
    cy.get('.auth-refresh-unavailable').should('not.exist');
  });

  for (const sameAccount of [true, false]) {
    it(`keeps the active route and draft only for the same account after a sibling login (same: ${sameAccount})`, () => {
      const key = 'coding-box-session-recovery:note';
      cy.visit('/#' + route, {
        onBeforeLoad(win) {
          login(win.localStorage);
        }
      });
      cy.wait('@authData');
      cy.get('coding-box-my-coding-jobs').should('be.visible');
      cy.window().then((win) => {
        win.sessionStorage.setItem(key, JSON.stringify({
          key: 'note', version: 1, data: 'unsaved text', createdAt: Date.now(), expiresAt: Date.now() + 60000,
          ownerId: JSON.stringify(['https://issuer.example', identity])
        }));
      });
      if (!sameAccount) stubSession(identity, { iss: 'https://other.example' });
      changeInSibling((store) => {
        store.setItem('coding-box-login-revision', 'second-login');
        store.setItem(activeLogin, 'second-login');
      });
      cy.wait('@authData');
      cy.location('hash').should('eq', sameAccount ? '#' + route : '#/home');
      cy.window().should((win) => {
        const draft = win.sessionStorage.getItem(key);
        if (sameAccount) expect(draft).to.contain('unsaved text');
        else expect(draft).to.be.null;
      });
    });
  }

  it('shows a name conflict on renewal and lets the user recheck after the account is corrected', () => {
    cy.visit('/#' + route, {
      onBeforeLoad(win) {
        login(win.localStorage);
      }
    });
    cy.get('coding-box-my-coding-jobs').should('be.visible');
    cy.intercept('POST', '**/api/auth/session', { statusCode: 409, body: { requestId: 'conflict-1' } });
    cy.window().then((win) => {
      win.dispatchEvent(new Event('focus'));
    });
    cy.get('.auth-refresh-unavailable')
      .should('contain.text', 'Der Anmeldename ist bereits einem anderen Konto zugeordnet.')
      .and('contain.text', 'conflict-1')
      .and('not.contain.text', 'vorübergehend nicht verfügbar');
    cy.intercept('POST', '**/api/auth/session', { body: browserSession(identity) }).as('recheck');
    cy.get('.auth-refresh-unavailable button').then((button) => button[0].click());
    cy.wait('@recheck');
    cy.get('.auth-refresh-unavailable').should('not.exist');
    cy.location('hash').should('eq', '#' + route);
  });

  it('removes the refresh warning in an open workspace when another tab renews the session', () => {
    cy.visit('/#' + route, {
      onBeforeLoad(win) {
        login(win.localStorage);
      }
    });
    cy.get('coding-box-my-coding-jobs').should('be.visible');
    cy.intercept('POST', '**/api/auth/session', { statusCode: 503, body: { code: 'provider-unavailable' } });
    cy.window().then((win) => {
      win.dispatchEvent(new Event('focus'));
    });
    cy.get('.auth-refresh-unavailable').should('be.visible');
    cy.intercept('POST', '**/api/auth/session', { body: browserSession(identity) }).as('validateRenewed');
    changeInSibling((store) => {
      store.setItem('coding-box-session-renewed', 'session:1');
    });
    cy.wait('@validateRenewed');
    cy.get('.auth-refresh-unavailable').should('not.exist');
    cy.get('coding-box-my-coding-jobs').should('be.visible');
    cy.location('hash').should('eq', '#' + route);
  });

  it('retries a rejected but locally unexpired token after a transient refresh failure', () => {
    cy.visit('/#' + route, {
      onBeforeLoad(win) {
        login(win.localStorage);
      }
    });
    cy.get('coding-box-my-coding-jobs').should('be.visible');
    let attempts = 0;
    cy.intercept('POST', '**/api/auth/session', (req) => {
      attempts += 1;
      req.reply(
        attempts === 1
          ? { statusCode: 503, body: { code: 'provider-unavailable' } }
          : { statusCode: 401, body: { code: 'session-invalid' } }
      );
    }).as('refresh');
    cy.window().then((win) => {
      win.dispatchEvent(new Event('focus'));
    });
    cy.wait('@refresh');
    // A window focus change would independently trigger validation and mask the button's behavior.
    cy.get('.auth-refresh-unavailable button')
      .should('be.visible')
      .then((button) => {
        expect(attempts, 'attempts before retry').to.eq(1);
        button[0].click();
      });
    cy.wrap(null).should(() => expect(attempts, 'refresh calls after retry').to.eq(2));
    cy.get('.login-button').should('be.visible');
  });

  it('keeps a deep link and its filter when a second tab completes login', () => {
    cy.visit('/#' + route);
    cy.get('.login-button').should('be.visible');
    cy.location('hash').should('include', 'returnUrl=');
    stubSession(identity);
    changeInSibling(login);
    cy.wait('@authData');
    cy.location('hash').should('eq', '#' + route);
    cy.get('coding-box-my-coding-jobs').should('be.visible');
  });

  function visitIndependentReplay(signedIn: boolean) {
    const player = `<!doctype html><html><body><main></main><script>
      window.addEventListener('message', event => {
        if (event.data.type === 'vopStartCommand') {
          document.querySelector('main').textContent = JSON.parse(event.data.unitState.dataParts.answer);
        }
      });
      parent.postMessage({ type: 'vopReadyNotification', apiVersion: '3.0' }, '*');
    </script></body></html>`;
    cy.intercept('POST', '**/replay-statistics', { body: {} });
    cy.intercept('GET', '**/replay-assets/*', {
      body: { unitDef: [{ data: '{}' }], player: [{ data: player }], vocs: [] }
    });
    cy.intercept('GET', '**/replay-response/**', {
      body: {
        response: { responses: [{ id: 'answer', content: JSON.stringify('Answer A') }] }
      }
    });
    const frame = () => cy.get<HTMLIFrameElement>('coding-box-unit-player iframe').its('0.contentDocument.body');
    const replay = '/replay/personA@code@booklet/UNIT/0?workspaceId=12&auth=' + fixtureToken({ workspace: 12 });
    cy.visit('/#' + replay, {
      onBeforeLoad(win) {
        if (signedIn) login(win.localStorage);
      }
    });
    frame().should('contain.text', 'Answer A');
    return frame;
  }

  function logoutInSibling(): void {
    changeInSibling((store) => {
      store.removeItem(activeLogin);
      store.setItem('coding-box-explicit-logout', 'logout');
    });
    cy.window().should((win) => expect(win.sessionStorage.getItem('coding-box-explicit-logout')).to.eq('logout'));
  }

  it('keeps the independent replay open if the account was already signed in', () => {
    const frame = visitIndependentReplay(true);
    logoutInSibling();
    cy.location('hash').should('include', '/replay/personA');
    cy.get('.re-authentication').should('not.exist');
    frame().should('contain.text', 'Answer A');
  });

  it('leaves an independent replay open when a second tab signs in and out', () => {
    const frame = visitIndependentReplay(false);
    cy.window().then((win) => expect(win.localStorage.getItem(activeLogin)).to.eq(null));
    cy.window().then((win) => {
      const observed = cy.stub().as('siblingLogin');
      win.addEventListener('storage', (event) => {
        if (event.key === activeLogin) observed();
      });
    });
    changeInSibling(login);
    cy.get('@siblingLogin').should('have.been.called');
    frame().should('contain.text', 'Answer A');
    logoutInSibling();
    cy.location('hash').should('include', '/replay/personA');
    frame().should('contain.text', 'Answer A');
  });
});
export {};
