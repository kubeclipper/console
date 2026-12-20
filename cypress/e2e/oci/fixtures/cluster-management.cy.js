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
  candidateRequest,
  deleteTestTemplate,
  openAuthenticatedPage,
  openClusterAction,
  templateDisplayName,
  templates,
  verifyCandidate,
} from '../../../support/oci-candidate';

const clusters = '/apis/api/core.kubeclipper.io/v1/clusters';
const registries = '/apis/api/core.kubeclipper.io/v1/registries';
const componentMeta = '/apis/api/config.kubeclipper.io/v1/componentmeta';
const operations = '/apis/api/operations.kubeclipper.io/v1alpha1/operations';
const tasks = '/apis/api/operations.kubeclipper.io/v1alpha1/operationtasks';

describe('OCI candidate cluster management', () => {
  const name = Cypress.env('ociManagedCluster');
  const clusterURL = `${clusters}/${name}`;
  const upgradeVersion = Cypress.env('ociUpgradeVersion');
  let cluster;
  let template;

  function read(url, qs) {
    return cy.window({ log: false }).then((win) => {
      const { token } = JSON.parse(win.localStorage.getItem('token')).value;
      return cy.request({
        url,
        qs,
        headers: { Authorization: `Bearer ${token}` },
        log: false,
      });
    });
  }

  function listOperations() {
    return read(operations, {
      fieldSelector: `spec.targetRef.uid=${cluster.metadata.uid}`,
    }).its('body.items');
  }

  function checkClusterUnchanged(action, original) {
    read(clusterURL)
      .its('body')
      .then(({ metadata, status, kubernetesVersion }) => {
        expect(metadata.uid).to.equal(cluster.metadata.uid);
        expect(status.phase).to.equal('Running');
        expect(kubernetesVersion).to.equal(cluster.kubernetesVersion);
      });
    listOperations().then((items) => {
      expect(
        items.filter((item) => item.spec.action === action),
        `recorded ${action} Operations`
      ).to.deep.equal(original);
    });
  }

  function openUpgradeForm() {
    expect(upgradeVersion, 'available upgrade version').to.match(
      /^v\d+\.\d+\.\d+$/
    );
    expect(cluster.kubernetesVersion).not.to.equal(upgradeVersion);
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
  }

  function openKubeconfig() {
    cy.intercept({ method: 'GET', pathname: `${clusterURL}/kubeconfig` }).as(
      'clusterKubeconfig'
    );
    openClusterAction(name, 'Certificate Management', 'View KubeConfig File');
    return cy
      .wait('@clusterKubeconfig', { log: false })
      .then(({ response }) => {
        expect(response.statusCode).to.equal(200);
        expect(
          typeof response.body === 'string' &&
            response.body.includes('apiVersion:'),
          'candidate returned a kubeconfig'
        ).to.be.true;
        return response.body;
      });
  }

  function cancelDialog(footer) {
    const cancel = getTitle('Cancel');
    // Ant Design inserts a space between the two Chinese characters.
    cy.contains(
      `${footer}:visible button`,
      cancel === '取消' ? /^取\s*消$/ : cancel
    ).click();
  }

  beforeEach(() => {
    template = undefined;
    verifyCandidate();
    expect(name, 'disposable AIO cluster fixture').to.match(
      /^oci-console-managed-[a-z0-9-]+$/
    );
    openAuthenticatedPage('/cluster');
    read(clusterURL)
      .its('body')
      .then((body) => {
        expect(body.metadata.name).to.equal(name);
        expect(body.metadata.uid).to.be.a('string').and.not.be.empty;
        expect(body.status.phase).to.equal('Running');
        expect(body.masters).to.have.length(1);
        expect(body.workers || []).to.be.empty;
        cluster = body;
      });
  });

  afterEach(() => deleteTestTemplate(template));

  it('[4-07] opens the selected cluster from its Region', () => {
    const regionLabel = 'topology.kubeclipper.io/region';
    const region = cluster.metadata.labels[regionLabel];
    expect(region, 'fixture Region').to.match(/^[a-z0-9.-]+$/);
    const regionPath = `/region/${region}`;
    const detailPath = `/cluster/${name}`;

    cy.intercept({
      method: 'GET',
      pathname: clusters,
      query: { labelSelector: `${regionLabel}=${region}` },
    }).as('regionClusters');
    cy.intercept({ method: 'GET', pathname: clusterURL }).as('regionCluster');
    cy.visit('/region');
    cy.get(`.ant-table-row a[href="${regionPath}"]`)
      .should('have.text', region)
      .click();
    cy.location('pathname').should('equal', regionPath);
    cy.contains('[role="tab"]', getTitle('Cluster List')).click();

    cy.wait('@regionClusters').then(({ response }) => {
      expect(response.statusCode).to.equal(200);
      const selected = response.body.items.find(
        ({ metadata }) => metadata.name === name
      );
      expect(selected, 'fixture cluster in the selected Region').to.exist;
      expect(selected.metadata.uid).to.equal(cluster.metadata.uid);
      expect(selected.metadata.labels[regionLabel]).to.equal(region);
    });
    cy.get(`.ant-table-row a[href="${detailPath}"]`)
      .should('have.text', name)
      .click();
    cy.location('pathname').should('equal', detailPath);
    cy.wait('@regionCluster').then(({ response }) => {
      expect(response.statusCode).to.equal(200);
      expect(response.body.metadata.uid).to.equal(cluster.metadata.uid);
    });
    cy.contains('[role="tab"]', getTitle('Nodes List')).should('be.visible');
    cy.contains('[role="tab"]', getTitle('Operation Log')).should('be.visible');
  });

  it('[4-07] shows Tasks belonging to the selected cluster Operation', () => {
    listOperations().then((items) => {
      const created = items.filter(
        (item) => item.spec.action === 'CreateCluster'
      );
      expect(created, 'fixture creation Operation').to.have.length(1);
      const [operation] = created;
      expect(operation.status.phase).to.equal('Succeeded');
      const { name: operationName, uid } = operation.metadata;

      cy.contains('.ant-table-row a', name).click();
      cy.clickByDetailTabs('Operation Log');
      cy.intercept({ method: 'GET', pathname: tasks }).as('operationTasks');
      cy.contains('.ant-table-row', operationName).within(() => {
        cy.contains(getTitle('Successful')).should('be.visible');
        cy.contains('button', getTitle('ViewLog')).click();
      });
      cy.get('.ant-modal-body:visible').should('be.visible');
      cy.wait('@operationTasks').then(({ request, response }) => {
        expect(new URL(request.url).searchParams.get('fieldSelector')).to.equal(
          `spec.operationRef.uid=${uid}`
        );
        expect(response.statusCode).to.equal(200);
        expect(response.body.items).not.to.be.empty;
        response.body.items.forEach((task) => {
          expect(task.spec.operationRef.uid).to.equal(uid);
        });
      });
    });
  });

  it('[4-07] blocks an AIO upgrade without maintenance confirmation', () => {
    listOperations().then((items) => {
      const original = items.filter(
        (item) => item.spec.action === 'UpgradeCluster'
      );
      let requests = 0;
      cy.intercept('POST', `${clusterURL}/upgrade`, () => {
        requests += 1;
      });
      openUpgradeForm();
      cy.get('#form-item-col-singleNodeMaintenance input').should(
        'not.be.checked'
      );
      cy.get('.ant-modal-footer:visible .ant-btn-primary').click();
      cy.get(
        '#form-item-col-singleNodeMaintenance .ant-form-item-explain-error'
      ).should('be.visible');
      checkClusterUnchanged('UpgradeCluster', original);
      cy.then(() => expect(requests, 'upgrade requests').to.equal(0));
    });
  });

  it('[4-07] discards a valid AIO upgrade draft when canceled', () => {
    listOperations().then((items) => {
      const original = items.filter(
        (item) => item.spec.action === 'UpgradeCluster'
      );
      let requests = 0;
      cy.intercept('POST', `${clusterURL}/upgrade`, () => {
        requests += 1;
      });
      openUpgradeForm();
      cy.formCheckboxClick('singleNodeMaintenance');
      cy.get('#form-item-col-singleNodeMaintenance input').should('be.checked');
      cancelDialog('.ant-modal-footer');
      cy.get('#form-item-col-singleNodeMaintenance').should('not.exist');
      checkClusterUnchanged('UpgradeCluster', original);
      cy.then(() => expect(requests, 'upgrade requests').to.equal(0));
    });
  });

  it('[4-07] keeps the cluster when the delete confirmation is canceled', () => {
    listOperations().then((items) => {
      const original = items.filter(
        (item) => item.spec.action === 'DeleteCluster'
      );
      let requests = 0;
      cy.intercept('DELETE', clusterURL, () => {
        requests += 1;
      });
      openClusterAction(name, 'Cluster Status', 'Delete Cluster');
      cancelDialog('.ant-modal-confirm-btns');
      cy.get('.ant-modal-confirm-btns:visible').should('not.exist');
      cy.contains('.ant-table-row a', name).should('be.visible');
      checkClusterUnchanged('DeleteCluster', original);
      cy.then(() => expect(requests, 'delete requests').to.equal(0));
    });
  });

  it('[4-09] saves the selected running cluster as a template', () => {
    const templateName = `oci-console-save-${Date.now().toString(36)}`;
    cy.intercept({ method: 'POST', pathname: templates }).as('saveTemplate');
    openClusterAction(name, 'Cluster Settings', 'Save as template');
    cy.formInput('templateName', templateName);
    cy.get('.ant-modal-footer:visible .ant-btn-primary').click();
    cy.wait('@saveTemplate').then(({ response }) => {
      expect(response.statusCode).to.equal(201);
      template = response.body.metadata;
      expect(template.annotations[templateDisplayName]).to.equal(templateName);
      candidateRequest({ url: `${templates}/${template.name}` })
        .its('body')
        .then((saved) => {
          expect(saved.metadata.uid).to.equal(template.uid);
          expect(saved.config.kubernetesVersion).to.equal(
            cluster.kubernetesVersion
          );
          expect(saved.config.imageRegistry).to.equal(cluster.imageRegistry);
          expect(saved.config.containerRuntime).to.deep.equal(
            cluster.containerRuntime
          );
          expect(saved.config.networking).to.deep.equal(cluster.networking);
        });
    });
  });

  it('[4-07, 4-12] displays the selected cluster kubeconfig in a read-only editor', () => {
    openKubeconfig().then((kubeconfig) => {
      cy.get('.terminal-modal-wrpper #ace-editor')
        .should('be.visible')
        .should(([element]) => {
          const editor = element.env?.editor;
          expect(
            editor?.getValue() === kubeconfig,
            'editor displays the kubeconfig for the selected cluster'
          ).to.be.true;
          expect(editor.getReadOnly(), 'editor is read-only').to.be.true;
        });
    });
  });

  it('[4-07, 4-12] downloads the selected cluster kubeconfig from the browser', () => {
    openKubeconfig().then((kubeconfig) => {
      cy.get('.terminal-modal-wrpper .ace_content').should(
        'contain.text',
        'apiVersion'
      );
      cy.contains(
        '.terminal-modal-wrpper div',
        `${getTitle('Download')} KubeConfig`
      ).click();
      cy.readFile(`${Cypress.config('downloadsFolder')}/kubeconfig.yaml`, {
        log: false,
      }).then((file) => {
        expect(
          file === kubeconfig,
          'download matches the response for the selected cluster'
        ).to.be.true;
      });
    });
  });
});
