/*
 * Copyright 2021 KubeClipper Authors.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import getTitle from '../../../support/common';
import {
  openAuthenticatedPage,
  verifyCandidate,
} from '../../../support/oci-candidate';

describe('OCI candidate per-user login history', () => {
  before(verifyCandidate);

  it('[4-07, 4-08] shows accepted and rejected logins for the selected account', () => {
    const username = Cypress.env('ociViewerUsername');
    const password = Cypress.env('ociViewerPassword');
    expect(username, 'disposable account').to.match(
      /^oci-console-view-[a-z0-9-]+$/
    );
    const wrongPassword = 'WrongPassword7';
    expect(
      Boolean(password && password !== wrongPassword),
      'valid fixture credential'
    ).to.be.true;

    for (const [credential, status] of [
      [password, 200],
      [wrongPassword, 401],
    ]) {
      cy.request({
        method: 'POST',
        url: '/apis/oauth/login',
        body: { username, password: credential },
        log: false,
        failOnStatusCode: false,
      })
        .its('status')
        .should('equal', status);
    }

    openAuthenticatedPage('/access/user');
    cy.tableSearchText(username);
    cy.intercept({
      method: 'GET',
      pathname: `/apis/api/iam.kubeclipper.io/v1/users/${username}/loginrecords`,
    }).as('loginHistory');
    cy.contains('.ant-table-row a', username).click();
    cy.clickByDetailTabs('Login Log');
    cy.wait('@loginHistory').then(({ response }) => {
      expect(response.statusCode).to.equal(200);
      const { items } = response.body;
      items.forEach(({ metadata }) => {
        expect(metadata.labels['iam.kubeclipper.io/user-ref']).to.equal(
          username
        );
      });
      expect(items.map(({ spec }) => spec.success)).to.include.members([
        true,
        false,
      ]);
    });
    cy.contains('.ant-table-row', getTitle('Success')).should(
      'contain.text',
      username
    );
    cy.contains('.ant-table-row', getTitle('Failed')).should(
      'contain.text',
      username
    );
  });
});
