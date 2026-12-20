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
  until,
  verifyCandidate,
  observeClusterCreate,
  confirmClusterCreate,
} from '../../../support/oci-candidate';

const core = '/apis/api/core.kubeclipper.io/v1';
const clusters = `${core}/clusters`;
const operations = '/apis/api/operations.kubeclipper.io/v1alpha1/operations';

describe('OCI candidate cluster creation without a template', () => {
  const master = Cypress.env('ociNodeID');
  const registry = Cypress.env('ociImageRegistry');
  const version = Cypress.env('ociKubernetesVersion');
  let name;
  let clusterUID;
  let submitted;

  const readCluster = () =>
    candidateRequest({ url: `${clusters}/${name}`, failOnStatusCode: false });

  function waitForCreation() {
    return until(
      () =>
        candidateRequest({
          url: operations,
          qs: { fieldSelector: `spec.targetRef.uid=${clusterUID}` },
        }),
      ({ body }) => {
        const creations = (body.items || []).filter(
          ({ spec }) => spec.action === 'CreateCluster'
        );
        expect(creations).to.have.length.at.most(1);
        const creation = creations[0];
        if (!creation) return false;
        expect(creation.spec.targetRef.uid).to.equal(clusterUID);
        expect(creation.status.phase).not.to.be.oneOf([
          'Failed',
          'Canceled',
          'TimedOut',
        ]);
        return creation.status.phase === 'Succeeded';
      },
      `CreateCluster did not complete for ${name}`
    );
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
    name = `oci-console-${Date.now().toString(36)}-${Cypress._.random(
      100,
      999
    )}`;
    clusterUID = undefined;
    submitted = false;
    expect(master, 'assigned idle Agent').to.match(/^[a-zA-Z0-9._-]+$/);
    expect(registry, 'candidate image Registry').to.be.a('string').and.not.be
      .empty;
    expect(version, 'candidate Kubernetes version').to.match(
      /^v\d+\.\d+\.\d+$/
    );
    verifyCandidate();
    openAuthenticatedPage('/cluster/create', false);
    candidateRequest({ url: `${core}/nodes/${master}` }).then(({ body }) => {
      expect(body.metadata.labels).not.to.have.property(
        'kubeclipper.io/cluster'
      );
      expect(
        body.status.conditions.some(
          ({ type, status }) => type === 'Ready' && status === 'True'
        )
      ).to.be.true;
    });
    readCluster().its('status').should('equal', 404);
  });

  afterEach(() => {
    if (!submitted) return;
    until(
      readCluster,
      ({ status, body }) => {
        expect(status).to.be.oneOf([200, 404]);
        return status === 404 || body.status.phase !== 'Installing';
      },
      `${name} is still installing before cleanup`
    ).then(({ status, body }) => {
      if (status === 404) return;
      expect(body.metadata.name).to.equal(name);
      expect(body.masters.map(({ id }) => id)).to.deep.equal([master]);
      if (clusterUID) expect(body.metadata.uid).to.equal(clusterUID);
      return candidateRequest({
        method: 'DELETE',
        url: `${clusters}/${name}`,
      })
        .its('status')
        .should('equal', 200);
    });
    until(
      readCluster,
      ({ status }) => status === 404,
      `${name} was not deleted`
    );
  });

  [
    { title: '[4-07] quick-creates a minimal AIO cluster', storage: false },
    {
      title: '[4-01, 4-07] creates an AIO with NFS CSI from the wizard',
      storage: true,
    },
  ].forEach(({ title, storage }) => {
    it(title, () => {
      const serverAddr = Cypress.env('ociNFSServer');
      const sharedPath = Cypress.env('ociNFSExportPath');
      const scName = `${name}-nfs`;
      observeClusterCreate('create');
      cy.formInput('name', name);
      cy.get(
        `#form-item-col-nodes .multi-transfer-left input[value="${master}"]`,
        { timeout: 30000 }
      ).check();
      cy.get('.multi-transfer-right .right-item .btn-to-right').first().click();
      cy.formArrayInputRemove('taints');
      cy.get('[data-action="step-next"]').click();
      cy.formSelect('kubernetesVersion', version, 0, false);
      cy.formSelect('imageRegistry', registry, 0, false);
      if (storage) {
        expect(serverAddr, 'reachable NFS server').to.be.a('string').and.not.be
          .empty;
        expect(sharedPath, 'NFS export assigned to this run').to.match(
          /^\/[^\s]+$/
        );
        cy.get('[data-action="step-next"]').click();
        cy.get('#form-item-col-storage [data-module="nfs-csi"]').click();
        cy.contains(
          '#form-item-col-storage .ant-checkbox-wrapper',
          'nfs-csi'
        ).click();
        nfsInput('ServerAddr', '服务地址').type(serverAddr);
        nfsInput('SharedPath', '共享路径').type(sharedPath);
        nfsInput('StorageClassName', '存储类名').clear().type(scName);
      }
      cy.get('[data-action="step-quick"]').click();
      cy.then(() => {
        submitted = true;
      });
      confirmClusterCreate();
      cy.wait('@create').then(({ request, response }) => {
        expect(response.statusCode).to.equal(200);
        expect(request.body.metadata.name).to.equal(name);
        expect(request.body.metadata.annotations).not.to.have.property(
          'kubeclipper.io/templateRef'
        );
        expect(request.body.masters.map(({ id }) => id)).to.deep.equal([
          master,
        ]);
        expect(request.body.workers || []).to.be.empty;
        expect(request.body.kubernetesVersion).to.equal(version);
        expect(request.body.imageRegistry).to.equal(registry);
        clusterUID = response.body.metadata.uid;
        expect(clusterUID).to.be.a('string').and.not.be.empty;
        if (storage) {
          expect(request.body.addons).to.have.length(1);
          expect(request.body.addons[0].name).to.equal('nfs-csi');
          expect(request.body.addons[0].config).to.include({
            serverAddr,
            sharedPath,
            scName,
          });
        } else {
          expect(request.body.addons || []).to.be.empty;
        }
      });
      cy.then(waitForCreation);
      until(
        readCluster,
        ({ status, body }) => {
          expect(status).to.equal(200);
          expect(body.metadata.uid).to.equal(clusterUID);
          return body.status.phase === 'Running';
        },
        `${name} did not reach Running`
      );
      cy.visit('/cluster');
      cy.get(`a[href="/cluster/${name}"]`).should('have.text', name);
      if (!storage) return;
      until(
        () =>
          candidateRequest({
            url: `/apis/cluster-proxy/${name}/apis/storage.k8s.io/v1/storageclasses/${scName}`,
            failOnStatusCode: false,
          }),
        ({ status, body }) => {
          expect(status).to.be.oneOf([200, 400, 404, 502, 503]);
          if (status !== 200) return false;
          expect(body.provisioner).to.equal('nfs.csi.k8s.io');
          expect(body.parameters).to.include({
            server: serverAddr,
            share: sharedPath,
          });
          return true;
        },
        `${scName} was not provisioned after creation`,
        2 * 60 * 1000
      );
    });
  });
});
