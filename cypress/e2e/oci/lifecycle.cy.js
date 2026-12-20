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
  createClusterTemplate,
  deleteTestTemplate,
  openAuthenticatedPage,
  openClusterAction,
  until,
  verifyCandidate,
  observeClusterCreate,
  confirmClusterCreate,
} from '../../support/oci-candidate';

const clusters = '/apis/api/core.kubeclipper.io/v1/clusters';
const registries = '/apis/api/core.kubeclipper.io/v1/registries';
const componentMeta = '/apis/api/config.kubeclipper.io/v1/componentmeta';
const operations = '/apis/api/operations.kubeclipper.io/v1alpha1/operations';
const templateRef = 'kubeclipper.io/templateRef';
describe('OCI candidate AIO lifecycle smoke', () => {
  const name = `oci-console-${Date.now().toString(36)}-${Cypress._.random(
    1000,
    9999
  )}`;
  const clusterURL = `${clusters}/${name}`;
  const masterID = Cypress.env('ociNodeID');
  const registry = Cypress.env('ociImageRegistry');
  const initialVersion = Cypress.env('ociKubernetesVersion');
  const upgradeVersion = Cypress.env('ociUpgradeVersion');
  const templateName = `${name}-source`;
  let template;
  let clusterUID;
  let submitted = false;

  function request(method, url, qs) {
    return candidateRequest({
      method,
      url,
      qs,
      failOnStatusCode: false,
    });
  }

  function waitCluster(version) {
    return until(
      () => request('GET', clusterURL),
      ({ status, body }) => {
        expect(status).to.equal(200);
        expect(body.metadata.uid).to.equal(clusterUID);
        expect(body.metadata.annotations[templateRef]).to.equal(template.name);
        const { phase } = body.status;
        expect(phase, 'cluster phase').not.to.match(/Failed$/);
        return phase === 'Running' && body.kubernetesVersion === version;
      },
      `cluster Running on ${version}`
    );
  }

  function waitOperation(action) {
    return until(
      () =>
        request('GET', operations, {
          fieldSelector: `spec.targetRef.uid=${clusterUID}`,
        }),
      ({ status, body }) => {
        expect(status).to.equal(200);
        const matches = (body.items || []).filter(
          (item) => item.spec.action === action
        );
        expect(matches.length, action).to.be.at.most(1);
        if (!matches.length) return false;
        const { phase } = matches[0].status;
        expect(phase, action).not.to.be.oneOf([
          'Failed',
          'TimedOut',
          'Canceled',
        ]);
        return phase === 'Succeeded';
      },
      action
    ).then(({ body }) => {
      const operation = body.items.find((item) => item.spec.action === action);
      const { uid } = operation.metadata;
      expect(uid, 'Operation UID').to.be.a('string').and.not.be.empty;
      expect(operation.spec.targetRef.uid).to.equal(clusterUID);
      cy.log(`${action} clusterUID=${clusterUID} operationUID=${uid}`);
    });
  }

  before(() => {
    verifyCandidate();
    expect(masterID, 'assigned Agent ID').to.match(/^[a-zA-Z0-9._-]+$/);
    expect(registry, 'image registry resource').to.be.a('string').and.not.be
      .empty;
    [initialVersion, upgradeVersion].forEach((version) => {
      expect(version).to.match(/^v[0-9]+\.[0-9]+\.[0-9]+$/);
    });
  });

  afterEach(() => {
    if (!submitted) return deleteTestTemplate(template);
    until(
      () => request('GET', clusterURL),
      ({ status, body }) => {
        if (status === 404) return true;
        expect(status).to.equal(200);
        return ![
          'Installing',
          'Upgrading',
          'Updating',
          'BackingUp',
          'Restoring',
        ].includes(body.status.phase);
      },
      'test cluster has no active mutation before cleanup'
    ).then(({ status, body }) => {
      if (status === 404) return;
      expect(body.metadata.name).to.equal(name);
      if (clusterUID) expect(body.metadata.uid).to.equal(clusterUID);
      if (body.status.phase === 'Terminating') return;
      return request('DELETE', clusterURL).its('status').should('eq', 200);
    });
    return until(
      () => request('GET', clusterURL),
      ({ status }) => {
        expect(status).to.be.oneOf([200, 404]);
        return status === 404;
      },
      'test cluster removed'
    ).then(() => deleteTestTemplate(template));
  });

  it('[4-07, 4-09] creates an AIO cluster from a template, then upgrades and deletes it', () => {
    openAuthenticatedPage('/cluster');
    createClusterTemplate(templateName).then(({ metadata }) => {
      template = metadata;
    });
    observeClusterCreate('createCluster');
    cy.clickHeaderButton(0);
    cy.location('pathname').should('include', '/cluster/create');
    cy.formInput('name', name);
    cy.formSelect('clusterTemplate', templateName, 0, false);
    cy.get(
      `#form-item-col-nodes .multi-transfer-left input[value="${masterID}"]`,
      { timeout: 30000 }
    ).check();
    cy.get('.multi-transfer-right .right-item .btn-to-right').first().click();
    cy.formArrayInputRemove('taints');
    cy.clickStepActionNextButton('step-next');
    cy.formSelect('kubernetesVersion', initialVersion, 0, false);
    cy.formSelect('imageRegistry', registry, 0, false);
    cy.clickStepActionNextButton('step-next');
    cy.clickStepActionNextButton('step-next');
    cy.then(() => {
      submitted = true;
    });
    confirmClusterCreate();
    cy.wait('@createCluster').then(({ request: create, response }) => {
      expect(response.statusCode).to.equal(200);
      expect(create.body.metadata.name).to.equal(name);
      expect(create.body.metadata.annotations[templateRef]).to.equal(
        template.name
      );
      expect(create.body.masters.map(({ id }) => id)).to.deep.equal([masterID]);
      expect(create.body.workers || []).to.be.empty;
      expect(create.body.masters[0].taints || []).to.be.empty;
      expect(create.body.imageRegistry).to.equal(registry);
      expect(create.body.kubernetesVersion).to.equal(initialVersion);
      clusterUID = response.body.metadata.uid;
      expect(clusterUID, 'cluster UID').to.be.a('string').and.not.be.empty;
      expect(response.body.status.packagePlan.components).not.to.be.empty;
    });
    waitCluster(initialVersion);
    waitOperation('CreateCluster');

    cy.visitPage('/cluster');
    cy.intercept({
      method: 'GET',
      pathname: componentMeta,
      query: { limit: '-1' },
    }).as('upgradeOptions');
    cy.intercept({
      method: 'GET',
      pathname: registries,
      query: { limit: '-1' },
    }).as('upgradeRegistries');
    openClusterAction(name, 'Cluster Status', 'Cluster Upgrade');
    cy.wait('@upgradeOptions').its('response.statusCode').should('equal', 200);
    cy.wait('@upgradeRegistries')
      .its('response.statusCode')
      .should('equal', 200);
    const selectedVersion = '#form-item-col-version .ant-select-selection-item';
    cy.get(selectedVersion)
      .should('be.visible')
      .invoke('text')
      .then((current) => {
        if (current === upgradeVersion) return;
        cy.get('#form-item-col-version .ant-select-selector').click();
        cy.contains(
          '.ant-select-dropdown:visible .ant-select-item-option',
          upgradeVersion
        ).click();
      });
    cy.get(selectedVersion).should('have.text', upgradeVersion);
    cy.intercept('POST', `${clusterURL}/upgrade`).as('upgradeCluster');
    cy.formCheckboxClick('singleNodeMaintenance');
    cy.get('.ant-modal-footer .ant-btn-primary').click();
    cy.wait('@upgradeCluster').then(({ request: upgrade, response }) => {
      expect(upgrade.body).to.deep.include({
        version: upgradeVersion,
        singleNodeMaintenance: true,
      });
      expect(response.statusCode).to.equal(200);
    });
    cy.get('#form-item-col-singleNodeMaintenance').should('not.exist');
    waitOperation('UpgradeCluster');
    waitCluster(upgradeVersion);

    cy.visitPage('/cluster');
    cy.intercept('DELETE', clusterURL).as('deleteCluster');
    openClusterAction(name, 'Cluster Status', 'Delete Cluster');
    cy.get('.ant-modal-confirm-btns .ant-btn-primary').click();
    cy.wait('@deleteCluster').its('response.statusCode').should('equal', 200);
    until(
      () => request('GET', clusterURL),
      ({ status }) => {
        expect(status).to.be.oneOf([200, 404]);
        return status === 404;
      },
      'normal deletion removed the test cluster'
    );
    cy.visitPage('/cluster');
    cy.contains('.ant-table-row', name).should('not.exist');
  });
});
