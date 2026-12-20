/*
 * Copyright 2021 KubeClipper Authors.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {
  openAuthenticatedPage,
  verifyCandidate,
} from '../../support/oci-candidate';

const clusters = '/apis/api/core.kubeclipper.io/v1/clusters';

describe('OCI candidate cluster list', () => {
  before(verifyCandidate);

  it('[4-07] filters clusters by name and clears the filter with Backspace', () => {
    openAuthenticatedPage('/cluster');
    const absentCluster = `oci-absent-${Date.now().toString(36)}`;
    cy.intercept({
      method: 'GET',
      pathname: clusters,
      query: { fuzzy: `name~${absentCluster}` },
    }).as('clusterSearch');
    cy.get('.magic-input-wrapper input').type(`${absentCluster}{enter}`);
    cy.wait('@clusterSearch')
      .its('response')
      .then(({ statusCode, body }) => {
        expect(statusCode).to.equal(200);
        expect(body.items).to.be.empty;
      });
    cy.contains('.magic-input-wrapper .ant-tag', absentCluster).should(
      'be.visible'
    );

    cy.intercept({ method: 'GET', pathname: clusters }).as('reloadClusters');
    cy.get('.magic-input-wrapper input')
      .should('have.value', '')
      .type('{backspace}');
    cy.wait('@reloadClusters').then(({ request, response }) => {
      expect(new URL(request.url).searchParams.get('fuzzy') || '').to.equal('');
      expect(response.statusCode).to.equal(200);
    });
    cy.contains('.magic-input-wrapper .ant-tag', absentCluster).should(
      'not.exist'
    );
  });
});
