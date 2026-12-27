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

import getTitle from '../../support/common';
import {
  candidateRequest,
  createClusterTemplate,
  deleteTestTemplate,
  openAuthenticatedPage,
  verifyCandidate,
  observeClusterCreate,
  confirmClusterCreate,
} from '../../support/oci-candidate';

const core = '/apis/api/core.kubeclipper.io/v1';
const clusters = `${core}/clusters`;
const nodes = `${core}/nodes`;
const registries = `${core}/registries`;
const componentMeta = '/apis/api/config.kubeclipper.io/v1/componentmeta';
const registryField = '#form-item-col-imageRegistry';

function selectAssignedMaster() {
  const masterID = Cypress.env('ociNodeID');
  expect(masterID, 'assigned free Agent').to.match(/^[a-zA-Z0-9._-]+$/);
  cy.get(
    `#form-item-col-nodes .multi-transfer-left input[value="${masterID}"]`,
    { timeout: 30000 }
  ).check();
  cy.get('.multi-transfer-right .right-item .btn-to-right').first().click();
}

function selectRegistry(registry = Cypress.env('ociImageRegistry')) {
  expect(registry, 'image registry resource').to.be.a('string').and.not.be
    .empty;
  cy.get(`${registryField} .ant-select-selector`).click({
    scrollBehavior: 'center',
  });
  cy.contains(
    '.ant-select-dropdown:visible .ant-select-item-option',
    registry,
    { timeout: 10000 }
  ).click();
}

function openClusterConfiguration() {
  selectAssignedMaster();
  cy.intercept({ method: 'GET', pathname: componentMeta }).as('versions');
  cy.intercept({ method: 'GET', pathname: registries }).as('registries');
  cy.clickStepActionNextButton('step-next');
  cy.wait('@versions').its('response.statusCode').should('equal', 200);
  cy.wait('@registries').its('response.statusCode').should('equal', 200);
}

describe('OCI candidate create wizard', () => {
  let alternateRegistry;
  let draftName;

  function createAlternateRegistry() {
    alternateRegistry = `oci-wizard-${Date.now().toString(
      36
    )}-${Cypress._.random(100, 999)}`;
    candidateRequest({
      method: 'POST',
      url: registries,
      body: {
        metadata: { name: alternateRegistry },
        scheme: 'http',
        host: '127.0.0.1:1',
      },
    }).then(({ status, body }) => {
      expect(status).to.equal(201);
      expect(body.metadata.name).to.equal(alternateRegistry);
    });
    return alternateRegistry;
  }

  function cleanAlternateRegistry() {
    const name = alternateRegistry;
    if (!name) return;
    return candidateRequest({
      url: `${core}/registry/${name}`,
      failOnStatusCode: false,
    }).then(({ status, body }) => {
      if (status === 404) return;
      expect(status).to.equal(200);
      expect(body.metadata.name).to.equal(name);
      return candidateRequest({
        method: 'DELETE',
        url: `${registries}/${name}`,
      })
        .its('status')
        .should('equal', 200);
    });
  }

  before(verifyCandidate);

  beforeEach(() => {
    alternateRegistry = undefined;
    draftName = `oci-draft-${Date.now().toString(36)}`;
    openAuthenticatedPage('/cluster/create', false);
    cy.formInput('name', draftName);
  });

  afterEach(cleanAlternateRegistry);

  it('[4-07] requires a selected node before opening cluster configuration', () => {
    cy.clickStepActionNextButton('step-next');
    cy.contains(
      '.ant-form-item-explain-error',
      getTitle('Please select nodes!')
    ).should('be.visible');
    cy.get('.ant-steps-item-active').should(
      'contain.text',
      getTitle('Node Config')
    );
  });

  it('[4-07] uses the platform default image Registry without an explicit selection', () => {
    openClusterConfiguration();
    cy.get('@versions')
      .its('response.body.defaultImageRegistry')
      .then((registry) => {
        expect(registry, 'platform default Registry').to.be.a('string').and.not
          .be.empty;
        cy.get(`${registryField} .ant-select-selection-item`).should(
          'contain.text',
          registry
        );
      });
    cy.clickStepActionNextButton('step-next');
    cy.get('.ant-steps-item-active').should(
      'contain.text',
      getTitle('Storage Config')
    );
  });

  it('[4-07] shows the explicitly selected Registry and Kubernetes version on review', () => {
    const version = Cypress.env('ociKubernetesVersion');
    const registry = createAlternateRegistry();
    expect(version, 'Kubernetes version').to.match(/^v\d+\.\d+\.\d+$/);
    openClusterConfiguration();
    cy.get('@versions')
      .its('response.body.defaultImageRegistry')
      .should('not.equal', registry);
    const versionField = '#form-item-col-kubernetesVersion';
    cy.get(`${versionField} .ant-select-selection-item`)
      .invoke('text')
      .should('match', /^v\d+\.\d+\.\d+/);
    cy.get(`${versionField} .ant-select-selector`).click({
      scrollBehavior: 'center',
    });
    cy.contains(
      '.ant-select-dropdown:visible .ant-select-item-option',
      version,
      { timeout: 10000 }
    ).click();
    selectRegistry(registry);
    cy.intercept({
      method: 'POST',
      pathname: clusters,
      query: { dryRun: 'true' },
    }).as('reviewPreflight');
    cy.clickStepActionNextButton('step-next');
    cy.clickStepActionNextButton('step-next');

    cy.get('.ant-steps-item-active').should(
      'contain.text',
      getTitle('Confirm Config')
    );
    cy.wait('@reviewPreflight', { responseTimeout: 80000 })
      .its('response.statusCode')
      .should('equal', 200);
    cy.get('.cluster-preflight tr[data-row-key]').should('exist');

    // The preflight report above the review can be taller than the viewport.
    const review = '#form-item-col-cluster';
    [
      getTitle('Image Registry'),
      registry,
      'http://127.0.0.1:1',
      getTitle('K8S Version'),
      version,
    ].forEach((text) => {
      cy.get(review).contains(text).scrollIntoView();
      cy.get(review).contains(text).should('be.visible');
    });
  });

  it('[4-07] discards a valid cluster draft from the review step', () => {
    let submitted = 0;
    observeClusterCreate('unexpectedCreate', () => {
      submitted += 1;
    });
    openClusterConfiguration();
    cy.clickStepActionNextButton('step-next');
    cy.clickStepActionNextButton('step-next');
    cy.get('.ant-steps-item-active').should(
      'contain.text',
      getTitle('Confirm Config')
    );
    // Ant Design may insert a space between the two Chinese characters.
    const cancel = getTitle('Cancel') === '取消' ? /^取\s*消$/ : /^Cancel$/;
    cy.contains('.step-footer button', cancel).click();
    cy.location('pathname').should('equal', '/cluster');
    cy.then(() => expect(submitted, 'create requests').to.equal(0));
    candidateRequest({
      url: `${clusters}/${draftName}`,
      failOnStatusCode: false,
    })
      .its('status')
      .should('equal', 404);
  });

  it('[4-07] blocks a selected Registry that has been removed until another is chosen', () => {
    const registry = createAlternateRegistry();
    const replacement = Cypress.env('ociImageRegistry');
    const nextStorage = `${getTitle('Next')}: ${getTitle('Storage Config')}`;
    openClusterConfiguration();
    selectRegistry(registry);
    cy.get(`${registryField} .ant-select-selection-item`).should(
      'contain.text',
      registry
    );
    cy.contains('.step-footer [data-action="step-next"]', nextStorage).click();
    cy.get('.ant-steps-item-active').should(
      'contain.text',
      getTitle('Storage Config')
    );
    cleanAlternateRegistry();

    cy.intercept({ method: 'GET', pathname: registries }).as(
      'updatedRegistries'
    );
    cy.intercept({ method: 'GET', pathname: componentMeta }).as(
      'updatedVersions'
    );
    cy.contains(
      '.step-footer button',
      `${getTitle('Previous')}: ${getTitle('Cluster Config')}`
    ).click();
    cy.wait('@updatedVersions').its('response.statusCode').should('equal', 200);
    cy.wait('@updatedRegistries').then(({ response }) => {
      expect(response.statusCode).to.equal(200);
      expect(
        response.body.items.map(({ metadata }) => metadata.name)
      ).not.to.include(registry);
    });
    const error = getTitle(
      'The selected image registry no longer exists. Select another source.'
    );
    cy.get(registryField).contains(error).scrollIntoView().should('be.visible');
    cy.contains('.step-footer [data-action="step-next"]', nextStorage).click();
    cy.get(`${registryField} .ant-form-item-explain-error`).should(
      'contain.text',
      error
    );
    cy.get('.ant-steps-item-active').should(
      'contain.text',
      getTitle('Cluster Config')
    );

    selectRegistry(replacement);
    cy.get(`${registryField} .ant-select-selection-item`).should(
      'contain.text',
      replacement
    );
    cy.get(registryField).contains(error).should('not.exist');
    cy.contains('.step-footer [data-action="step-next"]', nextStorage).click();
    cy.get('.ant-steps-item-active').should(
      'contain.text',
      getTitle('Storage Config')
    );
  });

  it('[4-07] recovers the Registry list when its initial request fails', () => {
    selectAssignedMaster();
    cy.intercept(
      { method: 'GET', pathname: registries, times: 1 },
      { statusCode: 503, body: { message: 'Registry list unavailable' } }
    ).as('failedRegistryList');
    cy.clickStepActionNextButton('step-next');
    cy.wait('@failedRegistryList').its('response.statusCode').should('eq', 503);

    const error = getTitle('Unable to load image registries.');
    cy.get(registryField).contains(error).scrollIntoView().should('be.visible');
    cy.clickStepActionNextButton('step-next');
    cy.get('.ant-steps-item-active').should(
      'contain.text',
      getTitle('Cluster Config')
    );

    cy.intercept({ method: 'GET', pathname: registries }).as('registryReload');
    cy.contains(`${registryField} a`, getTitle('Retry')).click();
    cy.wait('@registryReload').its('response.statusCode').should('eq', 200);
    cy.get(registryField).contains(error).should('not.exist');
    selectRegistry();
    cy.clickStepActionNextButton('step-next');
    cy.get('.ant-steps-item-active').should(
      'contain.text',
      getTitle('Storage Config')
    );
  });

  it('[6-13] offers NFS CSI and the current image Registry in the wizard', () => {
    openClusterConfiguration();

    cy.get('#form-item-col-offline, #form-item-col-localRegistry').should(
      'not.exist'
    );
    selectRegistry();
    cy.clickStepActionNextButton('step-next');
    cy.get('.ant-steps-item-active').should(
      'contain.text',
      getTitle('Storage Config')
    );
    cy.get('#form-item-col-storage [data-module="nfs-csi"]').should(
      'be.visible'
    );
    cy.get('#form-item-col-storage [data-module="nfs-provisioner"]').should(
      'not.exist'
    );
  });
});

describe('OCI candidate cluster creation from a template', () => {
  const templateRef = 'kubeclipper.io/templateRef';
  const version = Cypress.env('ociKubernetesVersion');
  let template;
  let name;

  before(verifyCandidate);

  beforeEach(() => {
    template = undefined;
    name = `oci-template-${Date.now().toString(36)}-${Cypress._.random(
      100,
      999
    )}`;
    openAuthenticatedPage('/cluster', false);
    createClusterTemplate(name).then((saved) => {
      template = saved;
    });
    cy.visitPage('/cluster/create', false);
    cy.formInput('name', name);
    cy.formSelect('clusterTemplate', name, 0, false);
  });

  afterEach(() => deleteTestTemplate(template?.metadata));

  it('[4-09] displays node validation when quick creation has no master', () => {
    cy.clickStepActionNextButton('step-quick');
    cy.contains(
      '.ant-form-item-explain-error',
      getTitle('Please select nodes!')
    ).should('be.visible');
    cy.get('.ant-steps-item-active').should(
      'contain.text',
      getTitle('Node Config')
    );
    cy.get('[data-action="step-confirm"]').should('not.exist');
  });

  [
    { flow: 'step-by-step', quick: false },
    { flow: 'quick', quick: true },
  ].forEach(({ flow, quick }) => {
    it(`[4-09] submits the selected template ID in ${flow} cluster creation`, () => {
      // Check the browser payload without reserving the Agent for an install.
      observeClusterCreate('createFromTemplate', (request) => request.destroy());
      if (quick) {
        selectAssignedMaster();
        cy.clickStepActionNextButton('step-quick');
      } else {
        openClusterConfiguration();
        cy.clickStepActionNextButton('step-next');
        cy.clickStepActionNextButton('step-next');
      }
      cy.get('.ant-steps-item-active').should(
        'contain.text',
        getTitle('Confirm Config')
      );
      cy.get('#form-item-col-cluster').should('contain.text', version);
      confirmClusterCreate();
      cy.wait('@createFromTemplate').then(({ request }) => {
        expect(request.body.metadata.name).to.equal(name);
        expect(request.body.networking.dnsDomain).to.equal(
          template.config.networking.dnsDomain
        );
        expect(request.body.metadata.annotations[templateRef]).to.equal(
          template.metadata.name
        );
      });
    });
  });
});

describe('OCI candidate control-plane selection', () => {
  const masters = ['ha-master-1', 'ha-master-2', 'ha-master-3'];
  const worker = 'ha-worker-1';
  let name;

  function selectNodes(ids, roleIndex) {
    ids.forEach((id) =>
      cy
        .get(`#form-item-col-nodes .multi-transfer-left input[value="${id}"]`)
        .check()
    );
    cy.get('#form-item-col-nodes .multi-transfer-right .right-item')
      .eq(roleIndex)
      .find('.btn-to-right')
      .click();
  }

  before(verifyCandidate);

  beforeEach(() => {
    name = `oci-ha-draft-${Date.now().toString(36)}`;
    openAuthenticatedPage('/cluster', false);
    candidateRequest({ url: `${nodes}/${Cypress.env('ociNodeID')}` }).then(
      ({ body: agent }) => {
        const items = [...masters, worker].map((id, index) => {
          const address = `192.0.2.${index + 1}`;
          return {
            ...agent,
            metadata: {
              ...agent.metadata,
              name: id,
              uid: id,
              labels: { 'topology.kubeclipper.io/region': 'default' },
            },
            status: {
              ...agent.status,
              ipv4DefaultIP: address,
              nodeIpv4DefaultIP: address,
              nodeInfo: { ...agent.status.nodeInfo, hostname: id },
            },
          };
        });
        // The browser checks role selection. OCI-KubernetesHA provisions real nodes.
        cy.intercept(
          { method: 'GET', pathname: nodes },
          { body: { items } }
        ).as('haAgents');
      }
    );
    cy.visit('/cluster/create');
    cy.wait('@haAgents').its('response.statusCode').should('equal', 200);
    cy.formInput('name', name);
  });

  it('[2.1-03, 4-07] blocks creation when two control-plane nodes are selected', () => {
    selectNodes(masters.slice(0, 2), 0);
    cy.clickStepActionNextButton('step-next');
    cy.contains(
      '.ant-form-item-explain-error',
      getTitle('Please keep the number of master nodes to an odd number!')
    ).should('be.visible');
    cy.get('.ant-steps-item-active').should(
      'contain.text',
      getTitle('Node Config')
    );
  });

  it('[2.1-03, 4-07] previews the three selected control-plane IDs and separate Worker ID', () => {
    cy.intercept({
      method: 'POST',
      pathname: clusters,
      query: { dryRun: 'true' },
    }).as('previewHA');
    selectNodes(masters, 0);
    selectNodes([worker], 1);
    cy.clickStepActionNextButton('step-next');
    cy.get('[data-action="step-quick"]', { timeout: 30000 })
      .should('be.enabled')
      .click();
    cy.get('.ant-steps-item-active').should(
      'contain.text',
      getTitle('Confirm Config')
    );
    cy.wait('@previewHA').then(({ request, response }) => {
      // The fixture IDs exist only in the selection UI. The real API must reject them.
      expect(response.statusCode).to.equal(400);
      expect(request.body.metadata.name).to.equal(name);
      expect(request.body.masters.map(({ id }) => id)).to.have.members(masters);
      expect(request.body.workers.map(({ id }) => id)).to.deep.equal([worker]);
    });
    cy.get('[data-action="step-confirm"]').should('be.disabled');
  });
});
