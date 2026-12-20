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
const operations = '/apis/api/operations.kubeclipper.io/v1alpha1/operations';
const clusterLabel = 'kubeclipper.io/cluster';
const clusters = `${core}/clusters`;

describe('OCI candidate Worker actions with NFS CSI', () => {
  const name = Cypress.env('ociManagedCluster');
  const worker = Cypress.env('ociWorkerNodeID');
  const storage = Cypress.env('ociManagedStorageClass');
  const clusterURL = `${clusters}/${name}`;
  const nodesURL = `${clusterURL}/nodes`;
  const agentURL = `${core}/nodes/${worker}`;
  const kubeNodes = `/apis/cluster-proxy/${name}/api/v1/nodes`;
  const storageURL = `/apis/cluster-proxy/${name}/apis/storage.k8s.io/v1/storageclasses/${storage}`;
  const nodeChange = (operation) => ({
    operation,
    role: 'worker',
    nodes: [{ id: worker }],
  });
  let uid;
  let master;
  let workerIP;
  let storageUID;
  let previousOperations;
  let touched;

  const readCluster = () => candidateRequest({ url: clusterURL }).its('body');
  const readAgent = () => candidateRequest({ url: agentURL }).its('body');
  const readOperations = () =>
    candidateRequest({
      url: operations,
      qs: { fieldSelector: `spec.targetRef.uid=${uid}` },
    }).its('body.items');

  function rememberOperations() {
    return readOperations().then((items) => {
      previousOperations = new Set(
        (items || []).map(({ metadata }) => metadata.name)
      );
    });
  }

  function waitForCluster() {
    return until(
      readCluster,
      (body) => {
        expect(body.metadata.uid).to.equal(uid);
        expect(body.masters.map(({ id }) => id)).to.deep.equal([master]);
        expect(body.status.phase).not.to.match(/Failed$/);
        return body.status.phase === 'Running';
      },
      `${name} did not return to Running`
    );
  }

  function checkMembership(present) {
    waitForCluster().then((body) => {
      expect((body.workers || []).map(({ id }) => id)).to.deep.equal(
        present ? [worker] : []
      );
    });
    until(
      readAgent,
      (body) =>
        (body.metadata.labels[clusterLabel] || '') === (present ? name : ''),
      `Agent ${worker} membership did not update`,
      2 * 60 * 1000
    );
    until(
      () => candidateRequest({ url: kubeNodes }),
      ({ body }) => {
        const node = body.items.find(({ status }) =>
          status.addresses.some(
            ({ type, address }) => type === 'InternalIP' && address === workerIP
          )
        );
        if (!present) return !node;
        return node?.status.conditions.some(
          ({ type, status }) => type === 'Ready' && status === 'True'
        );
      },
      `Kubernetes Worker ${workerIP} did not reach the expected membership`,
      4 * 60 * 1000
    );
    return candidateRequest({ url: storageURL }).then(({ body }) => {
      expect(body.metadata.uid).to.equal(storageUID);
      expect(body.provisioner).to.equal('nfs.csi.k8s.io');
    });
  }

  function waitForChange(operation) {
    const action = operation === 'add' ? 'AddNodes' : 'RemoveNodes';
    until(
      readOperations,
      (items) => {
        const matches = (items || []).filter(
          ({ metadata, spec }) =>
            spec.action === action && !previousOperations.has(metadata.name)
        );
        expect(matches).to.have.length.at.most(1);
        if (!matches.length) return false;
        const { spec, status } = matches[0];
        expect(spec.targetRef.uid).to.equal(uid);
        expect(status.phase).not.to.be.oneOf([
          'Failed',
          'TimedOut',
          'Canceled',
        ]);
        return status.phase === 'Succeeded';
      },
      `${action} did not complete for ${name}`
    );
    return checkMembership(operation === 'add');
  }

  function changeByAPI(operation) {
    rememberOperations();
    touched = true;
    candidateRequest({
      method: 'PUT',
      url: nodesURL,
      body: nodeChange(operation),
    })
      .its('body.metadata.uid')
      .should('equal', uid);
    return waitForChange(operation);
  }

  function checkSubmission(operation) {
    cy.wait('@changeWorker').then(({ request, response }) => {
      expect(response.statusCode).to.equal(200);
      expect(response.body.metadata.uid).to.equal(uid);
      expect(request.body).to.include({ operation, role: 'worker' });
      expect(request.body.nodes.map(({ id }) => id)).to.deep.equal([worker]);
    });
    return waitForChange(operation);
  }

  function openNodeList() {
    openAuthenticatedPage(`/cluster/${name}`, false);
    cy.contains('[role="tab"]', getTitle('Nodes List')).click();
  }

  function selectWorkerToAdd() {
    cy.get(
      `#form-item-col-nodes .multi-transfer-left input[value="${worker}"]`,
      {
        timeout: 30000,
      }
    ).check();
    cy.get(
      '.ant-modal-body:visible .multi-transfer-right .btn-to-right'
    ).click();
    cy.get('.ant-modal-footer:visible .ant-btn-primary').click();
  }

  beforeEach(() => {
    touched = false;
    expect(name, 'dedicated running fixture').to.match(
      /^oci-console-managed-[a-z0-9-]+$/
    );
    expect(worker, 'dedicated free Worker Agent').to.match(/^[a-z0-9-]+$/);
    expect(storage, 'fixture NFS StorageClass').to.match(/^[a-z0-9.-]+$/);
    verifyCandidate();
    openAuthenticatedPage('/cluster');
    readCluster().then((body) => {
      expect(body.status.phase).to.equal('Running');
      expect(body.masters).to.have.length(1);
      expect(body.workers || []).to.be.empty;
      uid = body.metadata.uid;
      master = body.masters[0].id;
      expect(worker).not.to.equal(master);
    });
    readAgent().then((body) => {
      expect(body.metadata.labels).not.to.have.property(clusterLabel);
      expect(
        body.status.conditions.some(
          ({ type, status }) => type === 'Ready' && status === 'True'
        )
      ).to.be.true;
      workerIP = body.status.ipv4DefaultIP;
      expect(workerIP).to.be.a('string').and.not.be.empty;
    });
    candidateRequest({ url: storageURL }).then(({ body }) => {
      expect(body.provisioner).to.equal('nfs.csi.k8s.io');
      storageUID = body.metadata.uid;
    });
    cy.intercept({ method: 'PUT', pathname: nodesURL }).as('changeWorker');
  });

  afterEach(() => {
    if (!touched) return;
    waitForCluster().then((body) => {
      const workers = (body.workers || []).map(({ id }) => id);
      if (workers.length) {
        expect(workers).to.deep.equal([worker]);
        return changeByAPI('remove');
      }
      return checkMembership(false);
    });
  });

  it('[2.2-01, 4-07] adds the selected Worker from the cluster list', () => {
    rememberOperations();
    openClusterAction(name, 'Node management', 'AddNode');
    touched = true;
    selectWorkerToAdd();
    checkSubmission('add');
  });

  it('[2.2-02, 4-07] removes the selected Worker from the cluster list', () => {
    changeByAPI('add');
    cy.intercept({ method: 'GET', pathname: clusters }).as('refreshClusters');
    cy.freshTable();
    cy.wait('@refreshClusters').then(({ response }) => {
      expect(response.statusCode).to.equal(200);
      const fixture = response.body.items.find(
        ({ metadata }) => metadata.uid === uid
      );
      expect(fixture.workers.map(({ id }) => id)).to.deep.equal([worker]);
    });
    rememberOperations();
    openClusterAction(name, 'Node management', 'RemoveNode');
    cy.then(() => {
      cy.contains('.ant-modal-body:visible .ant-table-row', workerIP)
        .find('input[type="radio"]')
        .check();
    });
    cy.get('.ant-modal-footer:visible .ant-btn-primary').click();
    checkSubmission('remove');
  });

  it('[2.2-01, 4-07] adds the selected Worker from the node list', () => {
    rememberOperations();
    openNodeList();
    cy.contains('.table-header-btns button', getTitle('AddNode')).click();
    touched = true;
    selectWorkerToAdd();
    checkSubmission('add');
    cy.then(() => cy.contains('.ant-table-row', workerIP).should('be.visible'));
  });

  it('[2.2-02, 4-07] removes the selected Worker using the node list batch action', () => {
    changeByAPI('add');
    rememberOperations();
    openNodeList();
    cy.then(() => {
      cy.contains('.ant-table-row', workerIP)
        .find('input[type="checkbox"]')
        .check();
    });
    const remove = getTitle('Remove') === '移除' ? /^移\s*除$/ : /^Remove$/;
    cy.contains('.table-header-btns button', remove).click();
    cy.get('.ant-modal-confirm-btns:visible .ant-btn-primary').click();
    checkSubmission('remove');
    cy.intercept({
      method: 'GET',
      pathname: `${core}/nodes`,
      query: { labelSelector: `${clusterLabel}=${name}` },
    }).as('refreshNodes');
    cy.freshTable();
    cy.wait('@refreshNodes').then(({ response }) => {
      expect(response.statusCode).to.equal(200);
      expect(
        response.body.items.map(({ metadata }) => metadata.name)
      ).to.deep.equal([master]);
    });
    cy.then(() => cy.contains('.ant-table-row', workerIP).should('not.exist'));
  });
});
