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

const core = '/apis/api/core.kubeclipper.io/v1';
const clusters = `${core}/clusters`;
const operations = '/apis/api/operations.kubeclipper.io/v1alpha1/operations';
const clusterLabel = 'kubeclipper.io/cluster';
const regionLabel = 'topology.kubeclipper.io/region';

describe('OCI candidate cluster name conflict', () => {
  it('[4-07] rejects the existing name without allocating the selected Agent', () => {
    const name = Cypress.env('ociManagedCluster');
    const agent = Cypress.env('ociNodeID');
    const clusterURL = `${clusters}/${name}`;
    const agentURL = `${core}/nodes/${agent}`;
    expect(name, 'disposable existing cluster').to.match(
      /^oci-console-managed-[a-z0-9-]+$/
    );
    expect(agent, 'unused Agent ID').to.match(/^[a-zA-Z0-9._-]+$/);
    verifyCandidate();
    openAuthenticatedPage('/cluster/create', false);

    let original;
    let agentUID;
    let creationOperations;
    const listCreations = () =>
      candidateRequest({
        url: operations,
        qs: { fieldSelector: `spec.targetRef.uid=${original.metadata.uid}` },
      }).then(({ body }) =>
        (body.items || [])
          .filter(({ spec }) => spec.action === 'CreateCluster')
          .map(({ metadata }) => metadata.uid)
      );

    candidateRequest({ url: clusterURL }).then(({ body }) => {
      expect(body.metadata.name).to.equal(name);
      expect(body.metadata.uid).to.be.a('string').and.not.be.empty;
      expect(body.status.phase).to.equal('Running');
      original = body;
    });
    candidateRequest({ url: agentURL }).then(({ body }) => {
      expect(body.metadata.labels[regionLabel]).to.equal(
        original.metadata.labels[regionLabel]
      );
      expect(body.metadata.labels).not.to.have.property(clusterLabel);
      expect(
        body.status.conditions.some(
          ({ type, status }) => type === 'Ready' && status === 'True'
        )
      ).to.equal(true);
      agentUID = body.metadata.uid;
    });
    cy.then(listCreations).then((items) => {
      expect(items).to.have.length(1);
      creationOperations = items;
    });

    cy.intercept({
      method: 'POST',
      pathname: clusters,
      query: { dryRun: 'true' },
    }).as('clusterPreview');
    cy.formInput('name', name);
    cy.get(
      `#form-item-col-nodes .multi-transfer-left input[value="${agent}"]`,
      { timeout: 30000 }
    ).check();
    cy.get('.multi-transfer-right .right-item .btn-to-right').first().click();
    cy.intercept({
      method: 'GET',
      pathname: '/apis/api/config.kubeclipper.io/v1/componentmeta',
    }).as('clusterOptions');
    cy.intercept({ method: 'GET', pathname: `${core}/registries` }).as(
      'registryOptions'
    );
    cy.get('[data-action="step-next"]').click();
    cy.wait('@registryOptions').its('response.statusCode').should('equal', 200);
    cy.wait('@clusterOptions').then(({ response }) => {
      expect(response.statusCode).to.equal(200);
      const registry = response.body.defaultImageRegistry;
      expect(registry).to.be.a('string').and.not.be.empty;
      cy.get('#form-item-col-imageRegistry .ant-select-selection-item').should(
        'contain.text',
        registry
      );
    });
    cy.get('[data-action="step-quick"]').click();
    const reason = `cluster ${name} already exists`;
    cy.wait('@clusterPreview').then(({ request, response }) => {
      expect(request.body.metadata.name).to.equal(name);
      expect(request.body.masters.map(({ id }) => id)).to.deep.equal([agent]);
      expect(response.statusCode).to.equal(400);
      expect(response.body.reason).to.equal(reason);
    });
    cy.contains('.cluster-preflight [role="alert"]', reason).should('be.visible');
    cy.get('[data-action="step-confirm"]').should('be.disabled');
    cy.location('pathname').should('equal', '/cluster/create');
    candidateRequest({ url: clusterURL }).then(({ body }) => {
      expect(body.metadata.uid).to.equal(original.metadata.uid);
      expect(body.masters).to.deep.equal(original.masters);
      expect(body.status.phase).to.equal('Running');
    });
    cy.then(listCreations).then((items) =>
      expect(items).to.deep.equal(creationOperations)
    );
    candidateRequest({ url: agentURL }).then(({ body }) => {
      expect(body.metadata.uid).to.equal(agentUID);
      expect(body.metadata.labels).not.to.have.property(clusterLabel);
    });
  });
});
