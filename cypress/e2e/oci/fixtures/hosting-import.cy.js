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
const providers = `${core}/cloudproviders`;
const clusters = `${core}/clusters`;
const nodes = `${core}/nodes`;
const operations = '/apis/api/operations.kubeclipper.io/v1alpha1/operations';
const clusterLabel = 'kubeclipper.io/cluster';
const providerLabel = 'kubeclipper.io/clusterProviderName';
const listPath = '/cluster/hosting';

describe('OCI candidate real kubeadm import', () => {
  let fixture;
  let name;
  let providerUID;
  let importedClusterUID;
  let submitted;

  const providerURL = () => `${providers}/${name}`;
  const clusterURL = () => `${clusters}/${name}`;
  const providerPath = () => `${listPath}/${name}`;
  const readProvider = () =>
    candidateRequest({ url: providerURL(), failOnStatusCode: false });
  const readCluster = () =>
    candidateRequest({ url: clusterURL(), failOnStatusCode: false });

  function sourceAgents() {
    return candidateRequest({ url: nodes, qs: { limit: -1 } }).then(
      ({ body }) =>
        (body.items || []).filter(
          (node) => node.status.ipv4DefaultIP === fixture.ip
        )
    );
  }

  function waitForImport() {
    until(
      readProvider,
      ({ status, body }) => {
        expect(status).to.equal(200);
        expect(body.metadata.uid).to.equal(providerUID);
        const ready = (body.status.conditions || []).find(
          ({ type }) => type === 'Ready'
        );
        expect(ready?.reason, 'provider sync result').not.to.equal(
          'SyncFailed'
        );
        return ready?.status === 'True' && ready.reason === 'SyncSucceed';
      },
      `provider ${name} did not complete the import`,
      5 * 60 * 1000
    );
    return until(
      readCluster,
      ({ status, body }) => {
        expect(status).to.be.oneOf([200, 404]);
        if (status === 404 || body.status.phase !== 'Running') return false;
        expect(body.metadata.labels[providerLabel]).to.equal(name);
        expect(body.kubernetesVersion).to.equal(fixture.version);
        expect(body.masters).to.have.length(1);
        expect(body.workers || []).to.be.empty;
        return true;
      },
      `no running cluster is linked to ${name}`,
      2 * 60 * 1000
    ).then(({ body: { masters } }) =>
      until(
        sourceAgents,
        (items) => {
          if (items.length !== 1) return false;
          return (
            items[0].metadata.name === masters[0].id &&
            items[0].metadata.labels[clusterLabel] === name &&
            (items[0].status.conditions || []).some(
              ({ type, status }) => type === 'Ready' && status === 'True'
            )
          );
        },
        `the original node was not registered as a Ready Agent for ${name}`,
        2 * 60 * 1000
      )
    );
  }

  function waitForRemoval() {
    const timeout = 5 * 60 * 1000;
    const removed = ({ status }) => {
      expect(status).to.be.oneOf([200, 404]);
      return status === 404;
    };
    until(readProvider, removed, `provider ${name} was not removed`, timeout);
    until(readCluster, removed, `cluster ${name} was not removed`, timeout);
    return until(
      sourceAgents,
      (items) => items.length === 0,
      `source Agent is still registered for ${name}`,
      timeout
    );
  }

  function rememberProvider(status, body) {
    expect(status).to.equal(201);
    expect(body.metadata.name).to.equal(name);
    providerUID = body.metadata.uid;
    expect(providerUID).to.be.a('string').and.not.be.empty;
  }

  function prepareImportedCluster() {
    submitted = true;
    candidateRequest({
      method: 'POST',
      url: providers,
      body: {
        metadata: { name },
        type: 'kubeadm',
        region: 'default',
        config: { clusterName: name, kubeConfig: btoa(fixture.kubeconfig) },
        ssh: {
          user: fixture.user,
          port: 22,
          privateKey: btoa(fixture.privateKey),
        },
      },
    }).then(({ body, status }) => rememberProvider(status, body));
    return waitForImport().then(() =>
      readCluster().then(({ body }) => {
        importedClusterUID = body.metadata.uid;
        expect(importedClusterUID).to.be.a('string').and.not.be.empty;
      })
    );
  }

  function openProviderAction(action) {
    cy.get(`a[href="${providerPath()}"]`)
      .closest('.ant-table-row')
      .find('.ant-dropdown-trigger')
      .click();
    return cy
      .contains('.ant-dropdown-menu-item:visible', getTitle(action))
      .click();
  }

  beforeEach(() => {
    name = `oci-console-import-${Date.now().toString(36)}-${Cypress._.random(
      100,
      999
    )}`;
    submitted = false;
    providerUID = undefined;
    importedClusterUID = undefined;
    const input = Cypress.env('ociHostingFixturePath');
    expect(input, 'dedicated fixture file').to.match(
      /^cypress\/fixtures\/oci-import-[a-z0-9-]+\.json$/
    );
    verifyCandidate();
    openAuthenticatedPage(listPath);
    cy.readFile(input, { log: false }).then((value) => {
      expect(value.ip).to.match(/^\d{1,3}(\.\d{1,3}){3}$/);
      expect(value.version).to.match(/^v\d+\.\d+\.\d+$/);
      expect(value.nodeUID).to.be.a('string').and.not.be.empty;
      expect(
        [value.kubeconfig, value.privateKey, value.password, value.user].every(
          (field) => typeof field === 'string' && field.length > 0
        ),
        'fixture contains a kubeconfig and both SSH credentials'
      ).to.be.true;
      fixture = value;
    });
    readProvider().its('status').should('equal', 404);
    cy.then(sourceAgents).should('be.empty');
  });

  afterEach(() => {
    if (!submitted) return;
    readProvider().then(({ status, body }) => {
      if (status === 404) return;
      expect(status).to.equal(200);
      expect(body.metadata.name).to.equal(name);
      if (providerUID) expect(body.metadata.uid).to.equal(providerUID);
      return candidateRequest({ method: 'DELETE', url: providerURL() })
        .its('status')
        .should('equal', 200);
    });
    waitForRemoval();
  });

  ['privateKey', 'password'].forEach((auth) => {
    it(`[4-11] imports the original kubeadm cluster with ${auth}`, () => {
      cy.intercept({ method: 'POST', pathname: providers }).as('addProvider');
      cy.get('.table-header-btns button.ant-btn-primary').click();
      cy.formInput('name', name);
      cy.formSelect('region', 'default');
      cy.formInput('user', fixture.user);
      cy.formInput('clusterName', name);
      cy.get(`#form-item-col-sshType input[value="${auth}"]`)
        .closest('label')
        .click();
      cy.get(`.ant-modal-body:visible [name="${auth}"]:visible`).type(
        fixture[auth],
        { log: false, delay: 0, parseSpecialCharSequences: false }
      );
      cy.get('.ant-modal-body:visible .ace_editor').click();
      cy.focused()
        .should('have.class', 'ace_text-input')
        .then(([$input]) => {
          const { ClipboardEvent, DataTransfer } =
            $input.ownerDocument.defaultView;
          const clipboardData = new DataTransfer();
          clipboardData.setData('text/plain', fixture.kubeconfig);
          $input.dispatchEvent(
            new ClipboardEvent('paste', {
              bubbles: true,
              cancelable: true,
              clipboardData,
            })
          );
        });
      submitted = true;
      cy.get('.ant-modal-footer:visible .ant-btn-primary').click();
      cy.wait('@addProvider', { log: false }).then(({ request, response }) => {
        expect(request.body.config.clusterName).to.equal(name);
        expect(atob(request.body.config.kubeConfig) === fixture.kubeconfig).to
          .be.true;
        expect(atob(request.body.ssh[auth]) === fixture[auth]).to.be.true;
        rememberProvider(response.statusCode, response.body);
      });
      waitForImport();
      openAuthenticatedPage(listPath);
      cy.get(`a[href="${providerPath()}"]`).should('have.text', name).click();
      cy.location('pathname').should('equal', providerPath());
      cy.get(`a[href="/cluster/${name}"]`).should('have.text', name);
      candidateRequest({
        url: `/apis/cluster-proxy/${name}/api/v1/nodes`,
      }).then(({ body }) =>
        expect(body.items.map(({ metadata }) => metadata.uid)).to.deep.equal([
          fixture.nodeUID,
        ])
      );
    });
  });

  it('[4-11] removes the selected kubeadm provider and its platform records', () => {
    prepareImportedCluster();
    cy.reload();
    cy.intercept({ method: 'DELETE', pathname: providerURL() }).as(
      'removeProvider'
    );
    openProviderAction('Remove');
    cy.contains('.ant-modal-confirm-content', name).should('be.visible');
    cy.get('.ant-modal-confirm-btns:visible .ant-btn-primary').click();
    cy.wait('@removeProvider').its('response.statusCode').should('equal', 200);
    waitForRemoval();
    cy.intercept({ method: 'GET', pathname: providers }).as('providerList');
    cy.reload();
    cy.wait('@providerList', { log: false })
      .its('response.statusCode')
      .should('equal', 200);
    cy.get(`a[href="${providerPath()}"]`).should('not.exist');
  });

  it('[4-11] saves the provider description and preserves its imported cluster', () => {
    const annotation = 'kubeclipper.io/description';
    const description = `Updated description for ${name}`;
    prepareImportedCluster();
    cy.reload();
    cy.intercept({ method: 'PUT', pathname: providerURL() }).as('editProvider');
    openProviderAction('Edit');
    cy.get('.ant-modal-body:visible [name="description"]')
      .clear()
      .type(description);
    cy.get('.ant-modal-footer:visible .ant-btn-primary').click();
    cy.wait('@editProvider', { log: false }).then(({ request, response }) => {
      expect(response.statusCode).to.equal(200);
      expect(request.body.metadata.annotations[annotation]).to.equal(
        description
      );
      expect(response.body.metadata.uid).to.equal(providerUID);
    });
    until(
      readProvider,
      ({ status, body }) => {
        expect(status).to.equal(200);
        expect(body.metadata.uid).to.equal(providerUID);
        expect(body.config.clusterName).to.equal(name);
        return body.metadata.annotations?.[annotation] === description;
      },
      'provider description was not saved'
    );
    waitForImport();
    cy.then(() =>
      readCluster().its('body.metadata.uid').should('equal', importedClusterUID)
    );
  });

  it('[4-11, 4-12] shows the imported cluster kubeconfig in a read-only editor', () => {
    prepareImportedCluster();
    openAuthenticatedPage('/cluster');
    cy.intercept({ method: 'GET', pathname: `${clusterURL()}/kubeconfig` }).as(
      'sourceKubeconfig'
    );
    openClusterAction(name, 'Certificate Management', 'View KubeConfig File');
    cy.wait('@sourceKubeconfig', { log: false }).then(({ response }) => {
      expect(response.statusCode).to.equal(200);
      const kubeconfig = response.body;
      expect(
        typeof kubeconfig === 'string' &&
          kubeconfig.includes('apiVersion: v1') &&
          kubeconfig.includes(`https://${fixture.ip}:6443`),
        'kubeconfig addresses the original source cluster'
      ).to.be.true;
      cy.get('.terminal-modal-wrpper #ace-editor').should(([element]) => {
        const editor = element.env?.editor;
        expect(editor?.getValue() === kubeconfig).to.be.true;
        expect(editor.getReadOnly()).to.be.true;
      });
    });
  });

  it('[4-11, 2.3-04] renews certificates on the imported kubeadm cluster', () => {
    prepareImportedCluster();
    openAuthenticatedPage('/cluster');
    const certURL = `${clusterURL()}/certification`;
    cy.intercept({ method: 'POST', pathname: certURL }).as('renewCertificate');
    openClusterAction(name, 'Certificate Management', 'Update Cluster License');
    cy.get('.ant-modal-confirm-btns:visible .ant-btn-primary').click();
    cy.wait('@renewCertificate', { log: false }).then(({ response }) => {
      expect(response.statusCode, response.body?.reason).to.equal(200);
      expect(response.body.metadata.uid).to.equal(importedClusterUID);
    });
    until(
      () =>
        candidateRequest({
          url: operations,
          qs: { fieldSelector: `spec.targetRef.uid=${importedClusterUID}` },
        }),
      ({ body }) => {
        const matches = (body.items || []).filter(
          ({ spec }) => spec.action === 'UpdateCertifications'
        );
        expect(matches).to.have.length.at.most(1);
        if (!matches.length) return false;
        const phase = matches[0].status.phase;
        expect(phase).not.to.be.oneOf(['Failed', 'Canceled', 'TimedOut']);
        return phase === 'Succeeded';
      },
      `certificate renewal did not succeed for ${name}`,
      4 * 60 * 1000
    );
    const kubeAPI = `/apis/cluster-proxy/${name}`;
    until(
      () =>
        candidateRequest({
          url: `${kubeAPI}/readyz`,
          failOnStatusCode: false,
        }),
      ({ status, body }) => {
        // The source API can accept connections before its RBAC cache is ready.
        if (status === 403) {
          expect(body).to.include({ kind: 'Status', reason: 'Forbidden' });
          expect(body.message).to.match(/cannot get path "\/readyz"$/);
          return false;
        }
        expect(status).to.be.oneOf([200, 500, 502, 503]);
        return status === 200 && body.trim() === 'ok';
      },
      'original Kubernetes API did not recover after certificate renewal',
      2 * 60 * 1000
    );
    candidateRequest({ url: `${kubeAPI}/api/v1/nodes` }).then(({ body }) => {
      expect(body.items).to.have.length(1);
      const [originalNode] = body.items;
      expect(originalNode.metadata.uid).to.equal(fixture.nodeUID);
      expect(
        originalNode.status.conditions.some(
          ({ type, status }) => type === 'Ready' && status === 'True'
        )
      ).to.be.true;
    });
  });
});
