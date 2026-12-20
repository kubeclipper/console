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
import { submitLogin, verifyCandidate } from '../../../support/oci-candidate';

const clusters = '/apis/api/core.kubeclipper.io/v1/clusters';

describe('OCI candidate read-only cluster access', () => {
  before(verifyCandidate);

  it('[4-07, 4-08b] lets a read-only user view a cluster and omits unauthorized actions', () => {
    const name = Cypress.env('ociManagedCluster');
    const username = Cypress.env('ociViewerUsername');
    const password = Cypress.env('ociViewerPassword');
    expect(name, 'disposable AIO cluster fixture').to.match(
      /^oci-console-managed-[a-z0-9-]+$/
    );
    expect(username, 'test viewer name').to.be.a('string').and.not.be.empty;
    expect(username).not.to.equal(Cypress.env('username'));
    expect(Boolean(password), 'test viewer credential is configured').to.be
      .true;
    submitLogin(username, password).then(({ statusCode, body }) => {
      expect(statusCode).to.equal(200);
      expect(Boolean(body.access_token), 'read-only session is authenticated')
        .to.be.true;
      cy.request({
        url: `${clusters}/${name}/kubeconfig`,
        headers: { Authorization: `Bearer ${body.access_token}` },
        failOnStatusCode: false,
        log: false,
      })
        .its('status')
        .should('equal', 403);
    });

    cy.location('pathname').should('equal', '/cluster');
    cy.contains('.ant-table-row a', name).should('be.visible');
    cy.contains('button', getTitle('Create Cluster')).should('not.exist');
    cy.contains('.ant-table-row', name)
      .find('.ant-dropdown-trigger')
      .should('not.exist');

    cy.intercept({ method: 'GET', pathname: `${clusters}/${name}` }).as(
      'clusterDetail'
    );
    cy.contains('.ant-table-row a', name).click();
    cy.wait('@clusterDetail').then(({ response }) => {
      expect(response.statusCode).to.equal(200);
      expect(response.body.metadata.name).to.equal(name);
      expect(response.body.status.phase).to.equal('Running');
    });
  });
});
