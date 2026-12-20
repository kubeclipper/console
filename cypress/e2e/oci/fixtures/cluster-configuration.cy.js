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
import getTitle from '../../../support/common';
import {
  candidateRequest,
  openAuthenticatedPage,
  openClusterAction,
  until,
  verifyCandidate,
} from '../../../support/oci-candidate';

const core = '/apis/api/core.kubeclipper.io/v1';
const registries = `${core}/registries`;
const operations = '/apis/api/operations.kubeclipper.io/v1alpha1/operations';
const descriptionKey = 'kubeclipper.io/description';
const externalIPKey = 'kubeclipper.io/externalIP';

describe('OCI candidate cluster configuration', () => {
  const name = Cypress.env('ociManagedCluster');
  const clusterURL = `${core}/clusters/${name}`;
  const detailPath = `/cluster/${name}`;
  let cluster;
  let restoreCluster;
  let registry;

  function readCluster() {
    return candidateRequest({ url: clusterURL }).its('body');
  }

  function listOperations(action) {
    return candidateRequest({
      url: operations,
      qs: { fieldSelector: `spec.targetRef.uid=${cluster.metadata.uid}` },
    }).then(({ body }) =>
      (body.items || []).filter((operation) => operation.spec.action === action)
    );
  }

  function waitForNewOperation(action, previous) {
    const previousUIDs = previous.map(({ metadata }) => metadata.uid);
    return until(
      () => listOperations(action),
      (items) => {
        const added = items.filter(
          ({ metadata }) => !previousUIDs.includes(metadata.uid)
        );
        expect(added, `new ${action} Operations`).to.have.length.at.most(1);
        const operation = added[0];
        const phase = operation?.status?.phase;
        if (!phase || phase === 'Pending' || phase === 'Running') return false;
        expect(operation.spec.targetRef.uid).to.equal(cluster.metadata.uid);
        expect(
          phase,
          `${action} Operation ${operation.metadata.name}`
        ).to.equal('Succeeded');
        return true;
      },
      `${action} did not finish on ${name}`,
      4 * 60 * 1000
    );
  }

  function expectDetailValue(card, label, value) {
    cy.contains('.detail-card-item h3', getTitle(card))
      .closest('.detail-card-item')
      .contains('.ant-col', getTitle(label))
      .closest('.ant-row')
      .should('contain.text', value);
  }

  function submitModal() {
    cy.get('.ant-modal-footer:visible .ant-btn-primary').click();
  }

  beforeEach(() => {
    restoreCluster = undefined;
    registry = undefined;
    expect(name, 'disposable AIO cluster fixture').to.match(
      /^oci-console-managed-[a-z0-9-]+$/
    );
    verifyCandidate();
    openAuthenticatedPage('/cluster');
    readCluster().then((value) => {
      expect(value.metadata.name).to.equal(name);
      expect(value.metadata.uid).to.be.a('string').and.not.be.empty;
      expect(value.status.phase).to.equal('Running');
      expect(value.masters).to.have.length(1);
      expect(value.workers || []).to.be.empty;
      cluster = value;
    });
  });

  afterEach(() => {
    if (!restoreCluster) return;
    const action = 'InstallComponents';
    const operationsBeforeRestore = registry
      ? listOperations(action)
      : cy.wrap([]);
    operationsBeforeRestore.then((previous) =>
      readCluster().then((current) => {
        expect(current.metadata.uid).to.equal(cluster.metadata.uid);
        const attached = (current.containerRuntime.registries || []).some(
          ({ registryRef }) => registryRef === registry
        );
        restoreCluster(current);
        return candidateRequest({
          method: 'PUT',
          url: clusterURL,
          body: current,
        })
          .its('status')
          .should('equal', 200)
          .then(() => {
            if (attached) return waitForNewOperation(action, previous);
          });
      })
    );
    if (registry) {
      candidateRequest({ method: 'DELETE', url: `${registries}/${registry}` })
        .its('status')
        .should('equal', 200);
    }
  });

  it('[4-07] opens the intended cluster and renders its basic and network values', () => {
    cy.intercept({ method: 'GET', pathname: clusterURL }).as('clusterDetail');
    cy.get(`a[href="${detailPath}"]`).should('have.text', name).click();
    cy.location('pathname').should('equal', detailPath);
    cy.wait('@clusterDetail').then(({ response }) => {
      expect(response.statusCode).to.equal(200);
      expect(response.body.metadata.uid).to.equal(cluster.metadata.uid);
    });
    cy.contains('[role="tab"]', getTitle('BaseDetail')).click();
    expectDetailValue(
      'Base Info',
      'Kubernetes Version',
      cluster.kubernetesVersion
    );
    expectDetailValue(
      'Base Info',
      'Container Runtime',
      `${cluster.containerRuntime.type} ${cluster.containerRuntime.version}`
    );
    expectDetailValue(
      'Network Info',
      'Service Subnet',
      cluster.networking.services.cidrBlocks[0]
    );
    expectDetailValue(
      'Network Info',
      'Pod V4 Cidr',
      cluster.networking.pods.cidrBlocks[0]
    );
  });

  it('[4-07] saves and reopens edits to the cluster description and access IP', () => {
    const description = `Edited from Console ${Date.now()}`;
    const ip = Cypress.env('ociManagedExternalIP');
    expect(ip, 'reachable IPv4 address for this fixture').to.match(
      /^\d{1,3}(\.\d{1,3}){3}$/
    );
    expect(cluster.metadata.labels[externalIPKey]).not.to.equal(ip);
    restoreCluster = (current) => {
      [descriptionKey, externalIPKey].forEach((key) => {
        const field = key === descriptionKey ? 'annotations' : 'labels';
        const original = cluster.metadata[field]?.[key];
        if (original === undefined) delete current.metadata[field]?.[key];
        else current.metadata[field][key] = original;
      });
    };

    cy.intercept({ method: 'PUT', pathname: clusterURL }).as('editCluster');
    openClusterAction(name, 'Cluster Settings', 'Edit');
    cy.get('#form-item-col-description input').clear().type(description);
    cy.inputIP('#form-item-col-externalIP .input-ip', ip);
    submitModal();
    cy.wait('@editCluster').then(({ request, response }) => {
      expect(request.body.metadata.annotations[descriptionKey]).to.equal(
        description
      );
      expect(request.body.metadata.labels[externalIPKey]).to.equal(ip);
      expect(response.statusCode).to.equal(200);
    });
    readCluster().then(({ metadata, status }) => {
      expect(metadata.uid).to.equal(cluster.metadata.uid);
      expect(metadata.annotations[descriptionKey]).to.equal(description);
      expect(metadata.labels[externalIPKey]).to.equal(ip);
      expect(status.phase).to.equal('Running');
    });
    openAuthenticatedPage('/cluster');
    cy.get(`tr[data-row-key="${name}"]`).should('contain.text', description);
    openClusterAction(name, 'Cluster Settings', 'Edit');
    cy.get('#form-item-col-description input').should(
      'have.value',
      description
    );
    cy.get('#form-item-col-externalIP .input-ip input').should(($inputs) => {
      expect([...$inputs].map((input) => input.value).join('.')).to.equal(ip);
    });
  });

  it('[4-07] applies the selected HTTP registry to the cluster runtime', () => {
    const registryName = `oci-console-cri-${Date.now()}`;
    const host = `${registryName}.example.test:5443`;
    const original = cluster.containerRuntime.registries || [];
    const chosen = [...original, { registryRef: registryName }];
    let previous;
    listOperations('InstallComponents').then((items) => {
      previous = items;
    });
    candidateRequest({
      method: 'POST',
      url: registries,
      body: { metadata: { name: registryName }, scheme: 'http', host },
    }).then(({ status }) => {
      expect(status).to.equal(201);
      registry = registryName;
      restoreCluster = (current) => {
        current.containerRuntime.registries = original;
      };
    });
    cy.intercept({ method: 'PUT', pathname: clusterURL }).as('editRegistry');
    let releaseOptions;
    const optionsReady = new Cypress.Promise((resolve) => {
      releaseOptions = resolve;
    });
    cy.intercept(
      { method: 'GET', pathname: registries, query: { limit: '-1' } },
      (request) => optionsReady.then(() => request.continue())
    ).as('registryOptions');
    openClusterAction(name, 'Cluster Settings', 'CRI Registry');
    cy.get('#form-item-col-registries .add-btn').click();
    cy.get('#form-item-col-registries .item-detail').should(
      'have.length',
      original.length + 1
    );
    cy.then(() => releaseOptions());
    cy.wait('@registryOptions').then(({ response }) => {
      expect(response.statusCode).to.equal(200);
      expect(
        response.body.items.some(
          ({ metadata }) => metadata.name === registryName
        )
      ).to.equal(true);
    });
    cy.get('#form-item-col-registries .item-detail')
      .last()
      .find('.ant-select-selector')
      .click();
    cy.contains(
      '.ant-select-dropdown:visible .ant-select-item-option',
      `${host} (${registryName})`
    ).click();
    submitModal();
    cy.wait('@editRegistry').then(({ request, response }) => {
      expect(request.body.containerRuntime.registries).to.deep.equal(chosen);
      expect(response.statusCode).to.equal(200);
    });
    cy.then(() => waitForNewOperation('InstallComponents', previous));
    readCluster().then(({ metadata, containerRuntime, status }) => {
      expect(metadata.uid).to.equal(cluster.metadata.uid);
      expect(containerRuntime.registries).to.deep.equal(chosen);
      expect(
        status.registries.some(
          (item) => item.host === host && item.scheme === 'http'
        )
      ).to.equal(true);
    });
  });

  it('[4-07, 2.3-04] updates the certificate of the selected cluster', () => {
    const action = 'UpdateCertifications';
    const certURL = `${clusterURL}/certification`;
    const namespaceURL = `/apis/cluster-proxy/${name}/api/v1/namespaces/default`;
    let namespaceUID;
    candidateRequest({ url: namespaceURL }).then(({ body }) => {
      expect(body.metadata.name).to.equal('default');
      namespaceUID = body.metadata.uid;
      expect(namespaceUID).to.be.a('string').and.not.be.empty;
    });
    let previous;
    listOperations(action).then((items) => {
      previous = items;
    });
    cy.intercept({ method: 'POST', pathname: certURL }).as('renewCertificate');
    openClusterAction(name, 'Certificate Management', 'Update Cluster License');
    cy.contains(
      '.ant-modal-confirm-title',
      getTitle('Update Cluster License')
    ).should('be.visible');
    cy.get('.ant-modal-confirm-btns:visible .ant-btn-primary').click();
    cy.wait('@renewCertificate').then(({ response }) => {
      expect(response.statusCode).to.equal(200);
      expect(response.body.metadata.uid).to.equal(cluster.metadata.uid);
    });
    cy.then(() => waitForNewOperation(action, previous));
    until(
      readCluster,
      (body) => body.status.phase === 'Running',
      `${name} did not return to Running after renewal`,
      2 * 60 * 1000
    ).then(({ metadata }) =>
      expect(metadata.uid).to.equal(cluster.metadata.uid)
    );
    until(
      () =>
        candidateRequest({
          url: namespaceURL,
          failOnStatusCode: false,
        }),
      ({ status, body }) => {
        // During restart the proxy may reach Kubernetes before its authorizer is ready.
        expect(status).to.be.oneOf([200, 403, 502, 503]);
        if (status !== 200) return false;
        expect(body.metadata.uid).to.equal(namespaceUID);
        return body.status.phase === 'Active';
      },
      `${name} API server did not regain readiness after renewal`,
      2 * 60 * 1000
    );
  });
});
