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

describe('OCI candidate NFS storage', () => {
  const name = Cypress.env('ociManagedCluster');
  const serverAddr = Cypress.env('ociNFSServer');
  const sharedPath = Cypress.env('ociNFSExportPath');
  const scName = `${name}-nfs`;
  const config = { serverAddr, sharedPath, scName, reclaimPolicy: 'Delete' };
  const addon = { name: 'nfs-csi', version: 'v1', config };
  const clusterURL = `${core}/clusters/${name}`;
  const plugins = `${clusterURL}/plugins`;
  const storageClass = `/apis/cluster-proxy/${name}/apis/storage.k8s.io/v1/storageclasses/${scName}`;
  let clusterUID;
  let touched;

  function readCluster() {
    return candidateRequest({ url: clusterURL }).its('body');
  }

  function installed(body) {
    return (body.addons || []).find(
      (item) => item.name === addon.name && item.config.scName === scName
    );
  }

  function waitForPlugin(response, action) {
    expect(response.statusCode || response.status).to.equal(200);
    const operationName = response.headers['x-operation-name'];
    expect(operationName, 'plugin Operation name').to.match(/^[a-z0-9-]+$/);
    return until(
      () => candidateRequest({ url: `${operations}/${operationName}` }),
      ({ body }) => {
        expect(body.metadata.name).to.equal(operationName);
        expect(body.spec.action).to.equal(action);
        expect(body.spec.targetRef.uid).to.equal(clusterUID);
        const { phase } = body.status;
        expect(phase, operationName).not.to.be.oneOf([
          'Failed',
          'TimedOut',
          'Canceled',
        ]);
        return phase === 'Succeeded';
      },
      action,
      4 * 60 * 1000
    );
  }

  function patchStorage(uninstall) {
    return candidateRequest({
      method: 'PATCH',
      url: plugins,
      body: { addons: [addon], uninstall },
    }).then((response) =>
      waitForPlugin(
        response,
        uninstall ? 'UninstallComponents' : 'InstallComponents'
      )
    );
  }

  function waitForRunning() {
    return until(
      readCluster,
      (body) => {
        expect(body.metadata.uid).to.equal(clusterUID);
        expect(body.status.phase).not.to.match(/Failed$/);
        return body.status.phase === 'Running';
      },
      `${name} did not return to Running`,
      2 * 60 * 1000
    );
  }

  function readStorageClass(failOnStatusCode) {
    return candidateRequest({ url: storageClass, failOnStatusCode });
  }

  function openStorage() {
    openAuthenticatedPage(`/cluster/${name}`, false);
    cy.contains('[role="tab"]', getTitle('Storage')).click();
    return cy
      .contains('.detail-card-item h3', addon.name)
      .closest('.detail-card-item');
  }

  function nfsInput(english, chinese) {
    return cy
      .get('#form-item-col-storage')
      .find(
        `input[title="${english}"]:visible, input[title="${chinese}"]:visible`
      )
      .should('have.length', 1);
  }

  beforeEach(() => {
    touched = false;
    expect(name, 'disposable cluster fixture').to.match(
      /^oci-console-managed-[a-z0-9-]+$/
    );
    expect(serverAddr, 'NFS fixture server').to.be.a('string').and.not.be.empty;
    expect(sharedPath, 'NFS fixture export path').to.match(/^\/[^\s]+$/);
    verifyCandidate();
    openAuthenticatedPage('/cluster');
    readCluster().then((body) => {
      clusterUID = body.metadata.uid;
      expect(clusterUID).to.be.a('string').and.not.be.empty;
      expect(body.metadata.name).to.equal(name);
      expect(body.status.phase).to.equal('Running');
      expect((body.addons || []).some(({ name: n }) => n === addon.name)).to.be
        .false;
    });
    readStorageClass(false).its('status').should('equal', 404);
  });

  afterEach(() => {
    if (!touched) return;
    waitForRunning()
      .then((body) => {
        if (installed(body)) return patchStorage(true).then(waitForRunning);
      })
      .then(() => readStorageClass(false).its('status').should('equal', 404));
  });

  it('[4-01, 4-07] installs NFS CSI and shows the configured storage in cluster details', () => {
    cy.intercept({ method: 'PATCH', pathname: plugins }).as('installNFS');
    openClusterAction(name, 'Plugin management', 'Add Storage');
    cy.location('pathname').should('equal', `/cluster/add-storage/${name}`);
    cy.get('#form-item-col-storage [data-module="nfs-csi"]').click();
    cy.contains('#form-item-col-storage .ant-checkbox-wrapper', addon.name)
      .should('be.visible')
      .click();
    nfsInput('ServerAddr', '服务地址').type(serverAddr);
    nfsInput('SharedPath', '共享路径').type(sharedPath);
    nfsInput('StorageClassName', '存储类名').clear().type(scName);
    touched = true;
    cy.get('.step-form-footer-btns .ant-btn-primary')
      .should('be.enabled')
      .click();
    cy.wait('@installNFS').then(({ request, response }) => {
      expect(request.body.uninstall).to.equal(false);
      expect(request.body.addons).to.have.length(1);
      expect(request.body.addons[0]).to.include({
        name: addon.name,
        version: 'v1',
      });
      expect(request.body.addons[0].config).to.include(config);
      return waitForPlugin(response, 'InstallComponents');
    });
    waitForRunning().then((body) => {
      expect(installed(body).config).to.include(config);
    });
    readStorageClass(true)
      .its('body')
      .then((body) => {
        expect(body.metadata.name).to.equal(scName);
        expect(body.provisioner).to.equal('nfs.csi.k8s.io');
        expect(body.parameters).to.include({
          server: serverAddr,
          share: sharedPath,
        });
        expect(body.reclaimPolicy).to.equal('Delete');
      });
    openStorage()
      .should('contain.text', scName)
      .and('contain.text', serverAddr)
      .and('contain.text', sharedPath);
  });

  it('[4-01, 4-07] removes the selected NFS plugin and its StorageClass', () => {
    touched = true;
    patchStorage(false);
    waitForRunning().then((body) => expect(installed(body)).to.exist);
    cy.intercept({ method: 'PATCH', pathname: plugins }).as('removeNFS');
    openStorage()
      .should('contain.text', scName)
      .find('button.ant-btn-dangerous')
      .click();
    cy.get('.ant-modal-confirm-btns:visible .ant-btn-primary').click();
    cy.wait('@removeNFS').then(({ request, response }) => {
      expect(request.body.uninstall).to.equal(true);
      expect(request.body.addons).to.have.length(1);
      expect(request.body.addons[0].config.scName).to.equal(scName);
      return waitForPlugin(response, 'UninstallComponents');
    });
    waitForRunning().then((body) => expect(installed(body)).to.be.undefined);
    readStorageClass(false).its('status').should('equal', 404);
    cy.contains('.detail-card-item h3', addon.name).should('not.exist');
  });
});
