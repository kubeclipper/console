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

import getTitle from './common';

export const templates = '/apis/api/core.kubeclipper.io/v1/templates';
export const templateDisplayName = 'kubeclipper.io/display-name';

function setCandidateLanguage() {
  cy.setCookie('lang', Cypress.env('language') === 'en' ? 'en' : 'zh-cn');
}

export function verifyCandidate() {
  const consoleRevision = Cypress.env('ociConsoleRevision');
  const backendRevision = Cypress.env('ociBackendRevision');
  expect(consoleRevision, 'full Console SHA').to.match(/^[0-9a-f]{40}$/);
  expect(backendRevision, 'full backend SHA').to.match(/^[0-9a-f]{40}$/);
  cy.request('/version.json')
    .its('body.commit_ref')
    .should('equal', consoleRevision);
  cy.request('/version').its('body.gitCommit').should('equal', backendRevision);
}

export function observeClusterCreate(alias, onSubmit) {
  let expectedConfirmation;
  cy.intercept(
    { method: 'POST', pathname: '/apis/api/core.kubeclipper.io/v1/clusters' },
    (request) => {
      if (request.query.dryRun === 'true') {
        request.on('response', ({ body }) => {
          const token = body?.confirmation;
          if (token) {
            expectedConfirmation = `v1:${token.planDigest}:${token.warningDigest}`;
          }
        });
        return;
      }
      expect(expectedConfirmation, 'preview confirmation').to.match(
        /^v1:[a-f0-9]{64}:[a-f0-9]{64}$/
      );
      expect(request.headers['x-kc-preflight-confirmation']).to.equal(
        expectedConfirmation
      );
      request.alias = alias;
      if (onSubmit) onSubmit(request);
    }
  );
}

export function confirmClusterCreate() {
  cy.get('body')
    .should(($body) => {
      const warnings = $body.find('.cluster-preflight input[type="checkbox"]');
      const confirm = $body.find('[data-action="step-confirm"]');
      expect(warnings.length > 0 || confirm.is(':enabled')).to.equal(true);
    })
    .then(($body) => {
      if ($body.find('.cluster-preflight input[type="checkbox"]').length) {
        cy.get('.cluster-preflight input[type="checkbox"]').check();
      }
    });
  cy.get('[data-action="step-confirm"]').should('be.enabled').click();
}

export function submitLogin(username, password) {
  setCandidateLanguage();
  cy.intercept('POST', '**/oauth/login').as('loginRequest');
  cy.visit('/auth/login');
  cy.get('#normal_login_username').type(username, {
    parseSpecialCharSequences: false,
  });
  cy.get('#normal_login_password').type(password, {
    log: false,
    parseSpecialCharSequences: false,
  });
  cy.loginFormSubmit();
  return cy.wait('@loginRequest').its('response');
}

export function openAuthenticatedPage(path, isTable = true) {
  setCandidateLanguage();
  cy.loginByApi(path, isTable);
}

export function candidateRequest(options) {
  return cy.then(() =>
    cy.request({
      ...options,
      headers: { Authorization: `Bearer ${Cypress.config('token').token}` },
      log: false,
    })
  );
}

export function createClusterTemplate(name) {
  const componentMeta = '/apis/api/config.kubeclipper.io/v1/componentmeta';
  return candidateRequest({ url: componentMeta }).then(({ body }) => {
    const version =
      Cypress.env('ociKubernetesVersion') || body.rules[0].version;
    const rule = body.rules.find((item) => item.version === version);
    expect(rule, `supported Kubernetes version ${version}`).to.exist;
    const { cri, cni } = rule.version_control;
    const containerd = cri.find(
      (item) => item.name === 'containerd' && item.default
    );
    const calico = cni.find((item) => item.name === 'calico' && item.default);
    return candidateRequest({
      method: 'POST',
      url: templates,
      body: {
        metadata: {
          annotations: { [templateDisplayName]: name },
          labels: {
            'kubeclipper.io/category': 'kubernetes',
            'kubeclipper.io/componentName': 'kubernetes',
            'kubeclipper.io/componentVersion': 'v1',
          },
        },
        config: {
          metadata: {},
          kubernetesVersion: version,
          imageRegistry:
            Cypress.env('ociImageRegistry') || body.defaultImageRegistry,
          workerNodeVip: '169.254.169.100',
          containerRuntime: {
            type: 'containerd',
            version: containerd.version,
            rootDir: '/var/lib/containerd',
          },
          networking: {
            ipFamily: 'IPv4',
            dnsDomain: 'template.cluster.local',
            proxyMode: 'ipvs',
            pods: { cidrBlocks: ['172.25.0.0/16'] },
            services: { cidrBlocks: ['10.96.0.0/12'] },
          },
          etcd: { dataDir: '/var/lib/etcd' },
          kubelet: { rootDir: '/var/lib/kubelet' },
          cni: {
            type: 'calico',
            version: calico.version,
            calico: {
              IPv4AutoDetection: 'first-found',
              IPv6AutoDetection: '',
              mode: 'Overlay-Vxlan-All',
              IPManger: true,
              mtu: 1440,
            },
          },
          addons: [],
        },
      },
    }).then(({ status, body: template }) => {
      expect(status).to.equal(201);
      expect(template.metadata.annotations[templateDisplayName]).to.equal(name);
      return template;
    });
  });
}

export function deleteTestTemplate(template) {
  if (!template) return;
  const url = `${templates}/${template.name}`;
  return candidateRequest({ url, failOnStatusCode: false }).then(
    ({ status, body }) => {
      if (status === 404) return;
      expect(status).to.equal(200);
      expect(body.metadata.uid).to.equal(template.uid);
      return candidateRequest({ method: 'DELETE', url })
        .its('status')
        .should('eq', 200);
    }
  );
}

export function openClusterAction(name, menu, action) {
  const menuTimeout = 15000;
  cy.get(`a[href="/cluster/${name}"]`)
    .closest('.ant-table-row')
    .find('.ant-dropdown-trigger')
    .click();
  const submenuTitle = () =>
    cy.contains(
      '.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-submenu-title',
      getTitle(menu),
      { timeout: menuTimeout }
    );
  submenuTitle().should('be.visible').focus();
  cy.focused().type('{rightarrow}');
  return submenuTitle()
    .should(($title) => {
      expect($title.attr('aria-expanded'), 'cluster action menu').to.equal(
        'true'
      );
    })
    .invoke('attr', 'aria-controls')
    .then((popup) =>
      cy
        .get(`[id="${popup}"]`, { timeout: menuTimeout })
        .should('be.visible')
        .contains('.ant-dropdown-menu-item', getTitle(action))
        .should('not.have.class', 'ant-dropdown-menu-item-disabled')
        .click()
    );
}

export function until(read, ready, description, timeout = 20 * 60 * 1000) {
  return cy.then(() => {
    const deadline = Date.now() + timeout;
    function poll() {
      return read().then((response) => {
        if (ready(response)) return response;
        expect(Date.now(), description).to.be.lessThan(deadline);
        return cy.wait(2000, { log: false }).then(poll);
      });
    }
    return poll();
  });
}
