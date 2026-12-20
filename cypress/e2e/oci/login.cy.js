/*
 * Copyright 2021 KubeClipper Authors.
 *
 *  Licensed under the Apache License, Version 2.0 (the "License");
 *  you may not use this file except in compliance with the License.
 *  You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 *  Unless required by applicable law or agreed to in writing, software
 *  distributed under the License is distributed on an "AS IS" BASIS,
 *  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 *  See the License for the specific language governing permissions and
 *  limitations under the License.
 */

import { submitLogin, verifyCandidate } from '../../support/oci-candidate';

const clusters = '/apis/api/core.kubeclipper.io/v1/clusters';
const users = '/apis/api/iam.kubeclipper.io/v1/users';

describe('OCI candidate authentication', () => {
  let adminAuthorization;
  let logoutUser;

  function manageUser(method, url, body) {
    return cy.then(() =>
      cy.request({
        method,
        url,
        body,
        headers: { Authorization: adminAuthorization },
        failOnStatusCode: false,
        log: false,
      })
    );
  }

  before(verifyCandidate);

  afterEach(() => {
    if (!logoutUser) return;
    const { name, uid } = logoutUser;
    const url = `${users}/${name}`;
    logoutUser = undefined;
    return manageUser('GET', url).then(({ status, body }) => {
      expect(status).to.equal(200);
      expect(body.metadata.uid).to.equal(uid);
      return manageUser('DELETE', url).its('status').should('equal', 200);
    });
  });

  it('[4-07] redirects an anonymous visit to the real login form', () => {
    cy.visit('/cluster');
    cy.location('pathname').should('equal', '/auth/login');
    cy.get('#normal_login').should('be.visible');
  });

  it('[4-07] signs in as administrator and opens the protected cluster list', () => {
    cy.intercept({ method: 'GET', pathname: clusters }).as('clusterList');
    submitLogin(Cypress.env('username'), Cypress.env('password')).then(
      ({ statusCode, body }) => {
        expect(statusCode).to.equal(200);
        expect(Boolean(body.access_token), 'login issued an access token').to.be
          .true;
      }
    );
    cy.location('pathname').should('equal', '/cluster');
    cy.wait('@clusterList').its('response.statusCode').should('equal', 200);
  });

  it('[4-07] refuses unknown credentials in the real browser flow', () => {
    const absentUser = `oci-absent-${Date.now().toString(36)}`;
    submitLogin(absentUser, 'Invalid-for-unknown-user-1').then(
      ({ statusCode, body }) => {
        expect(statusCode).to.equal(401);
        expect(body).not.to.have.property('access_token');
      }
    );
    cy.get('.ant-notification-notice .anticon-close-circle').should(
      'be.visible'
    );
    cy.location('pathname').should('equal', '/auth/login');
  });

  it('[4-07] signs out and revokes access to the protected cluster list', () => {
    // Match the headless Electron desktop size for the avatar dropdown.
    cy.viewport(1280, 720);
    const username = `oci-logout-${Date.now().toString(36)}`;
    const password = `Kc!8Oci${Cypress._.random(100000, 999999)}`;
    // The server revokes all sessions for the signed-out account.
    cy.request({
      method: 'POST',
      url: '/apis/oauth/login',
      body: {
        username: Cypress.env('username'),
        password: Cypress.env('password'),
      },
      failOnStatusCode: false,
      log: false,
    }).then(({ status, body }) => {
      expect(status).to.equal(200);
      expect(Boolean(body.access_token), 'admin fixture token').to.be.true;
      adminAuthorization = `Bearer ${body.access_token}`;
    });
    manageUser('POST', users, {
      apiVersion: 'iam.kubeclipper.io/v1',
      kind: 'User',
      metadata: {
        name: username,
        annotations: { 'iam.kubeclipper.io/role': 'platform-view' },
      },
      spec: { password },
    }).then(({ status, body }) => {
      expect(status).to.equal(200);
      logoutUser = body.metadata;
      expect(logoutUser.name).to.equal(username);
      expect(logoutUser.uid).to.be.a('string').and.not.be.empty;
    });

    let authorization;
    const checkAccess = (status) =>
      cy.then(() =>
        cy
          .request({
            url: clusters,
            headers: { Authorization: authorization },
            failOnStatusCode: false,
            log: false,
          })
          .its('status')
          .should('equal', status)
      );
    submitLogin(username, password).then(({ statusCode, body }) => {
      expect(statusCode).to.equal(200);
      expect(Boolean(body.access_token), 'login issued an access token').to.be
        .true;
      authorization = `Bearer ${body.access_token}`;
    });
    cy.location('pathname').should('equal', '/cluster');
    checkAccess(200);
    cy.clickAvatarButton('Sign Out');
    cy.location('pathname', { timeout: 20000 }).should('equal', '/auth/login');
    checkAccess(401);
    cy.visit('/cluster');
    cy.location('pathname').should('equal', '/auth/login');
    cy.get('#normal_login').should('be.visible');
  });
});
