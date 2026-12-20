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
import getTitle, { testCase } from '../../../support/common';
import {
  candidateRequest,
  createClusterTemplate,
  deleteTestTemplate,
  openAuthenticatedPage,
  templateDisplayName,
  templates,
} from '../../../support/oci-candidate';

const page = '/cluster/template';
const componentMeta = '/apis/api/config.kubeclipper.io/v1/componentmeta';
const descriptionKey = 'kubeclipper.io/description';
const nfsConfig = { serverAddr: '192.0.2.10', sharedPath: '/template-share' };

describe('Template management', () => {
  let name;
  let template;

  const row = () => cy.get(`.ant-table-row[data-row-key="${template.name}"]`);
  const templateURL = () => `${templates}/${template.name}`;

  function readTemplate() {
    return candidateRequest({ url: templateURL() }).its('body');
  }

  function openNFS() {
    cy.contains('[role="tab"]', `nfs-csi ${getTitle('Template')}`).click();
    cy.location('search').should('include', 'tab=nfs-csi');
  }

  function nfsInput(english, chinese) {
    return cy
      .get('#form-item-col-plugins')
      .find(`input[title="${english}"], input[title="${chinese}"]`)
      .should('have.length', 1);
  }

  function addTemplate() {
    cy.get('.table-header-btns button.ant-btn-primary')
      .should('have.length', 1)
      .click();
  }

  function confirmNFSTemplate() {
    cy.get('.step-form-footer-btns button.ant-btn-primary')
      .should('have.length', 1)
      .click();
  }

  function watchCreate() {
    cy.intercept({ method: 'POST', pathname: templates }).as('createTemplate');
  }

  function verifyCreation(config) {
    cy.wait('@createTemplate').then(({ response }) => {
      expect(response.statusCode).to.equal(201);
      template = response.body.metadata;
      expect(template.annotations[templateDisplayName]).to.equal(name);
      readTemplate().then((saved) => {
        expect(saved.metadata.uid).to.equal(template.uid);
        expect(saved.config).to.deep.include(config);
      });
      row().should('contain.text', name);
    });
  }

  function saveClusterTemplate() {
    cy.clickStepActionNextButton('step-next');
    cy.clickStepActionNextButton('step-next');
    cy.clickStepActionNextButton('step-confirm');
  }

  function seedClusterTemplate() {
    createClusterTemplate(name).then(({ metadata }) => {
      template = metadata;
    });
    cy.reload();
  }

  function seedNFSTemplate() {
    candidateRequest({
      method: 'POST',
      url: templates,
      body: {
        metadata: {
          annotations: { [templateDisplayName]: name },
          labels: {
            'kubeclipper.io/category': 'storage',
            'kubeclipper.io/componentName': 'nfs-csi',
            'kubeclipper.io/componentVersion': 'v1',
          },
        },
        config: { ...nfsConfig, replicas: 1, scName: 'test-nfs' },
      },
    }).then(({ status, body }) => {
      expect(status).to.equal(201);
      template = body.metadata;
    });
    cy.reload();
  }

  function deleteThroughConsole() {
    cy.then(() => {
      cy.intercept({ method: 'DELETE', pathname: templateURL() }).as(
        'deleteTemplate'
      );
      row().contains('button', getTitle('Delete')).click();
      cy.get('.ant-modal-confirm-btns:visible .ant-btn-primary').click();
      cy.wait('@deleteTemplate').its('response.statusCode').should('eq', 200);
      row().should('not.exist');
      candidateRequest({ url: templateURL(), failOnStatusCode: false })
        .its('status')
        .should('eq', 404);
    });
  }

  beforeEach(() => {
    name = `oci-ui-template-${Date.now().toString(36)}-${Cypress._.random(
      100,
      999
    )}`;
    template = undefined;
    openAuthenticatedPage(page);
  });

  afterEach(() => deleteTestTemplate(template));

  it(
    ...testCase('集群管理-模版管理-Cluster 模版-添加-1').smoke().value(),
    () => {
      watchCreate();
      cy.intercept({ method: 'GET', pathname: componentMeta }).as(
        'templateVersions'
      );
      addTemplate();
      cy.wait('@templateVersions').its('response.statusCode').should('eq', 200);
      const version = Cypress.env('ociKubernetesVersion');
      cy.get(
        '#form-item-col-kubernetesVersion .ant-select-selection-item'
      ).should('be.visible');
      cy.get('#form-item-col-templateName input')
        .should('have.value', '')
        .type(name);
      if (version) cy.formSelect('kubernetesVersion', version, 0, false);
      saveClusterTemplate();
      verifyCreation(version ? { kubernetesVersion: version } : {});
    }
  );

  it(
    ...testCase('集群管理-模版管理-Cluster 模版-编辑-1').smoke().value(),
    () => {
      const description = 'Description edited through the template form';
      seedClusterTemplate();
      cy.then(() => {
        cy.intercept({ method: 'PUT', pathname: templateURL() }).as(
          'editTemplate'
        );
        row().contains('button', getTitle('Edit')).click();
        cy.get('#form-item-col-templateName input').should('have.value', name);
        cy.formInput('templateDescription', description);
        saveClusterTemplate();
        cy.wait('@editTemplate').its('response.statusCode').should('eq', 200);
        readTemplate().then(({ metadata }) => {
          expect(metadata.uid).to.equal(template.uid);
          expect(metadata.annotations[descriptionKey]).to.equal(description);
        });
        row().should('contain.text', description);
      });
    }
  );

  it(
    ...testCase('集群管理-模版管理-Cluster 模版-删除-1').smoke().value(),
    () => {
      seedClusterTemplate();
      deleteThroughConsole();
    }
  );

  it(...testCase('集群管理-模版管理-插件模版-添加-1').smoke().value(), () => {
    openNFS();
    watchCreate();
    addTemplate();
    cy.formInput('templateName', name);
    nfsInput('ServerAddr', '服务地址').type(nfsConfig.serverAddr);
    nfsInput('SharedPath', '共享路径').type(nfsConfig.sharedPath);
    confirmNFSTemplate();
    verifyCreation(nfsConfig);
  });

  it(...testCase('集群管理-模版管理-插件模版-编辑-1').smoke().value(), () => {
    const sharedPath = '/updated-template-share';
    openNFS();
    seedNFSTemplate();
    cy.then(() => {
      cy.intercept({ method: 'PUT', pathname: templateURL() }).as(
        'editTemplate'
      );
      row().contains('button', getTitle('Edit')).click();
      nfsInput('SharedPath', '共享路径')
        .should('have.value', nfsConfig.sharedPath)
        .clear()
        .type(sharedPath)
        .blur();
      confirmNFSTemplate();
      cy.wait('@editTemplate').its('response.statusCode').should('eq', 200);
      readTemplate().then(({ metadata, config }) => {
        expect(metadata.uid).to.equal(template.uid);
        expect(config).to.include({
          serverAddr: nfsConfig.serverAddr,
          sharedPath,
        });
      });
      row().should('contain.text', name);
    });
  });

  it(...testCase('集群管理-模版管理-插件模版-删除-1').smoke().value(), () => {
    openNFS();
    seedNFSTemplate();
    deleteThroughConsole();
  });
});
