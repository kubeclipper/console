/*
 * Copyright 2021 KubeClipper Authors.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import getTitle from '../../../support/common';
import {
  candidateRequest,
  openAuthenticatedPage,
  verifyCandidate,
} from '../../../support/oci-candidate';

const users = '/apis/api/iam.kubeclipper.io/v1/users';
const clusters = '/apis/api/core.kubeclipper.io/v1/clusters';
const userPage = '/access/user';
const roleKey = 'iam.kubeclipper.io/role';
const providerKey = 'iam.kubeclipper.io/idp';
const subjectKey = 'iam.kubeclipper.io/origin-uid';
const role = 'platform-view';

describe('OCI candidate OIDC account', () => {
  const provider = Cypress.env('ociOIDCProvider');
  const origin = Cypress.env('ociOIDCOrigin');
  const username = Cypress.env('ociOIDCUsername');
  const password = Cypress.env('ociOIDCPassword');
  const mappedUser = Cypress.env('ociOIDCMappedUser');
  const subject = String(Cypress.env('ociOIDCSubject') || '');
  const userURL = `${users}/${mappedUser}`;
  const row = () => cy.get(`.ant-table-row[data-row-key="${mappedUser}"]`);
  let canClean;
  let uid;

  function signInWithDex() {
    cy.clearLocalStorage();
    cy.intercept('GET', '**/api/config.kubeclipper.io/v1/oauth').as(
      'providers'
    );
    cy.intercept('GET', `**/oauth/cb/${provider}?*`).as('oidcCallback');
    cy.visit('/auth/login');
    cy.wait('@providers').then(({ response }) => {
      expect(response.statusCode).to.equal(200);
      const dex = response.body.identityProviders.find(
        ({ name }) => name === provider
      );
      const endpoint = dex?.provider?.endpoint?.authURL;
      expect(endpoint, 'authorization endpoint discovered by KC').to.be.a(
        'string'
      ).and.not.to.be.empty;
      expect(new URL(endpoint).origin).to.equal(origin);
    });
    cy.contains('button', provider, { timeout: 20000 }).click();
    cy.origin(
      origin,
      { args: { loginName: username, loginPassword: password } },
      ({ loginName, loginPassword }) => {
        cy.location('pathname', { timeout: 20000 }).should(
          'include',
          '/dex/auth'
        );
        cy.get('input[name="login"]').type(loginName, {
          log: false,
          parseSpecialCharSequences: false,
        });
        cy.get('input[type="password"]').type(loginPassword, {
          log: false,
          parseSpecialCharSequences: false,
        });
        cy.get('button[type="submit"]').click();
      }
    );
    return cy
      .wait('@oidcCallback', { log: false })
      .then(({ request, response }) => {
        expect(new URL(request.url).searchParams.has('code')).to.be.true;
        expect(response.statusCode).to.equal(200);
        expect(Boolean(response.body.access_token), 'KC issued a session').to.be
          .true;
        return response.body.access_token;
      });
  }

  function verifyMapping(user) {
    const { metadata } = user;
    expect(metadata.name).to.equal(mappedUser);
    expect(metadata.labels).to.include({
      [providerKey]: provider,
      [subjectKey]: subject,
    });
    expect(metadata.uid).to.be.a('string').and.not.be.empty;
    if (uid) expect(metadata.uid).to.equal(uid);
  }

  function readUser() {
    return candidateRequest({ url: userURL })
      .its('body')
      .then((user) => {
        verifyMapping(user);
        return user;
      });
  }

  function registerExternalUser() {
    signInWithDex();
    cy.location('pathname', { timeout: 20000 }).should(
      'equal',
      '/auth/empty-role'
    );
    readUser().then((user) => {
      uid = user.metadata.uid;
      expect(user.metadata.annotations?.[roleKey]).not.to.be.ok;
    });
  }

  function openUserEditor() {
    openAuthenticatedPage(userPage);
    row().contains('button', getTitle('Edit')).click();
    cy.formSelect('role', role, 0, false);
  }

  function saveUser() {
    cy.intercept({ method: 'PUT', pathname: userURL }).as('editExternalUser');
    cy.get('.ant-modal-footer:visible .ant-btn-primary').click();
    cy.wait('@editExternalUser').its('response.statusCode').should('eq', 200);
  }

  beforeEach(() => {
    uid = undefined;
    canClean = false;
    verifyCandidate();
    expect(provider, 'configured Dex provider name').to.match(
      /^[a-zA-Z0-9._-]+$/
    );
    expect(origin, 'Dex origin').to.match(/^https?:\/\/[^/]+$/);
    expect(Boolean(username && password), 'dedicated Dex account is configured')
      .to.be.true;
    expect(mappedUser, 'reserved KC username').to.match(/^[a-z0-9-]+$/);
    expect(subject, 'expected Dex subject').not.to.be.empty;
    openAuthenticatedPage(userPage);
    candidateRequest({ url: userURL, failOnStatusCode: false })
      .its('status')
      .should('eq', 404)
      .then(() => {
        canClean = true;
      });
  });

  afterEach(() => {
    if (!canClean) return;
    return candidateRequest({ url: userURL, failOnStatusCode: false }).then(
      ({ status, body }) => {
        if (status === 404) return;
        expect(status).to.equal(200);
        verifyMapping(body);
        return candidateRequest({ method: 'DELETE', url: userURL })
          .its('status')
          .should('eq', 200);
      }
    );
  });

  it('[7-01] maps a first Dex login and shows the unassigned role page', () => {
    registerExternalUser();
  });

  it('[7-01] lets a Dex user sign in with an assigned read-only role', () => {
    registerExternalUser();
    openUserEditor();
    saveUser();
    readUser().then((user) =>
      expect(user.metadata.annotations[roleKey]).to.equal(role)
    );

    signInWithDex().then((token) => {
      const access = (method) =>
        cy.request({
          method,
          url: clusters,
          headers: { Authorization: `Bearer ${token}` },
          log: false,
          failOnStatusCode: false,
        });
      access('GET').its('status').should('eq', 200);
      access('POST').its('status').should('eq', 403);
    });
    cy.location('pathname', { timeout: 20000 }).should('equal', '/cluster');
  });

  it('[7-01] edits external contact data while preserving the mapped identity', () => {
    const email = 'oci-external-contact@example.com';
    const phone = '13800138000';
    registerExternalUser();
    openUserEditor();
    cy.formInput('email', email);
    cy.formInput('phone', phone);
    saveUser();
    readUser().its('spec').should('deep.include', { email, phone });
    row().should('contain.text', email).and('contain.text', phone);
  });

  it('[7-01] shows the identity provider and omits local password reset', () => {
    registerExternalUser();
    openAuthenticatedPage(userPage);
    row().within(() => {
      cy.contains('td', provider).should('be.visible');
      cy.contains('button', getTitle('Edit')).should('be.visible');
      cy.contains('button', getTitle('Delete')).should('be.visible');
      cy.contains(getTitle('Reset Password')).should('not.exist');
    });
  });

  it('[7-01] removes the selected external account', () => {
    registerExternalUser();
    openAuthenticatedPage(userPage);
    cy.intercept({ method: 'DELETE', pathname: userURL }).as(
      'deleteExternalUser'
    );
    row().contains('button', getTitle('Delete')).click();
    cy.get('.ant-modal-confirm-btns:visible .ant-btn-primary').click();
    cy.wait('@deleteExternalUser').its('response.statusCode').should('eq', 200);
    row().should('not.exist');
    candidateRequest({ url: userURL, failOnStatusCode: false })
      .its('status')
      .should('eq', 404);
  });
});
