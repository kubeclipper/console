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
import {
  candidateRequest,
  openAuthenticatedPage,
  verifyCandidate,
} from '../../../support/oci-candidate';

const clusters = '/apis/api/core.kubeclipper.io/v1/clusters';

describe('OCI preflight confirmation', () => {
  it('invalidates prior consent when the submitted input changes', () => {
    const agent = Cypress.env('ociNodeID');
    const name = `oci-consent-${Date.now().toString(36)}`;
    verifyCandidate();
    openAuthenticatedPage('/cluster/create', false);
    cy.formInput('name', name);
    cy.get(
      `#form-item-col-nodes .multi-transfer-left input[value="${agent}"]`,
      { timeout: 30000 }
    ).check();
    cy.get('.multi-transfer-right .right-item .btn-to-right').first().click();
    cy.intercept({
      method: 'GET',
      pathname: '/apis/api/core.kubeclipper.io/v1/registries',
    }).as('registries');
    cy.get('[data-action="step-next"]').click();
    cy.wait('@registries').its('response.statusCode').should('equal', 200);
    // The test host uses tmpfs under /run with 256 MiB to 15 GiB free.
    cy.get('#form-item-col-etcdDataDir input').clear().type(`/run/${name}`);
    let token;
    cy.intercept({ method: 'POST', pathname: clusters }, (req) => {
      if (req.query.dryRun === 'true') {
        req.alias = 'preview';
        return;
      }
      req.alias = 'submit';
      expect(req.headers['x-kc-preflight-confirmation']).to.equal(token);
      expect(req.query.acceptPreflightWarnings).to.equal('true');
      // Exercise the real admission check without changing any shared tags.
      req.url += '&timeout=601';
    });
    cy.get('[data-action="step-quick"]').click();
    cy.wait('@preview', { responseTimeout: 80000 }).then(({ response }) => {
      expect(response.statusCode).to.equal(200);
      expect(response.body.preflight.status).to.equal('warning');
      const c = response.body.confirmation;
      token = `v1:${c.planDigest}:${c.warningDigest}`;
    });
    const confirm = '[data-action="step-confirm"]';
    const accept = '.cluster-preflight input[type="checkbox"]';
    cy.get(confirm).should('be.disabled');
    cy.get(accept).check();
    cy.get(confirm).should('be.enabled').click();
    cy.wait('@submit', { responseTimeout: 80000 }).then(({ response }) => {
      expect(response.statusCode).to.equal(409);
      expect(response.body.reason).to.equal('PreflightChanged');
      expect(response.body.confirmation.planDigest).not.to.equal(
        token.split(':')[1]
      );
    });
    cy.get(accept).should('not.be.checked');
    cy.get(confirm).should('be.disabled');
    candidateRequest({ url: `${clusters}/${name}`, failOnStatusCode: false })
      .its('status')
      .should('equal', 404);
  });
});
