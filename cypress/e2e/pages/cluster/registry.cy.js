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
  openAuthenticatedPage,
  until,
} from '../../../support/oci-candidate';

const core = '/apis/api/core.kubeclipper.io/v1';
const registries = `${core}/registries`;
const host = 'registry.example.test:5443';
const description = 'Created by the Registry form test';

describe('镜像仓库', () => {
  let name;
  const prefix = () => `console-tests/${name}`;
  const detailURL = () => `${core}/registry/${name}`;
  const row = () => cy.get(`.ant-table-row[data-row-key="${name}"]`);
  const caInput = '#form-item-col-ca textarea';

  function fillRegistry(scheme) {
    cy.intercept({ method: 'POST', pathname: registries }).as('createRegistry');
    cy.get('.table-header-btns button.ant-btn-primary')
      .should('have.length', 1)
      .click();
    cy.formInput('name', name);
    cy.formInput('description', description);
    cy.formInput('address', `${scheme}://${host}/${prefix()}`);
  }

  function expandCertificates() {
    cy.contains(
      '.ant-modal-body:visible button',
      getTitle('Expand Advanced Options')
    ).click();
  }

  function saveRegistry(scheme, { ca = '', skipVerify = false, auth } = {}) {
    const address = `${scheme}://${host}/${prefix()}`;
    cy.get('.ant-modal-footer:visible .ant-btn-primary').click();
    cy.wait('@createRegistry').then(({ request, response }) => {
      expect(request.body).to.include({
        scheme,
        host,
        repositoryPrefix: prefix(),
        skipVerify,
      });
      expect(request.body.metadata.name).to.equal(name);
      expect(request.body.ca || '').to.equal(ca);
      expect(response.statusCode).to.equal(201);
      expect(response.body.metadata.uid).to.be.a('string').and.not.be.empty;
      if (auth) {
        expect(request.body.auth.username).to.equal(auth.username);
        expect(request.body.auth.password === auth.password).to.equal(true);
        expect(response.body.auth).to.deep.equal({
          username: auth.username,
          password: '******',
        });
      }
      candidateRequest({ url: detailURL() }).then(({ body }) => {
        expect(body.metadata.uid).to.equal(response.body.metadata.uid);
        expect(body).to.include({ scheme, host, repositoryPrefix: prefix() });
        expect(body.ca || '').to.equal(ca);
        expect(Boolean(body.skipVerify)).to.equal(skipVerify);
        if (auth) expect(body.auth).to.deep.equal(response.body.auth);
      });
    });
    row().should('contain.text', address).and('contain.text', description);
  }

  function expectDeleted() {
    return until(
      () => candidateRequest({ url: detailURL(), failOnStatusCode: false }),
      ({ status }) => status === 404,
      'Registry record was not deleted',
      10000
    );
  }

  beforeEach(() => {
    name = undefined;
    openAuthenticatedPage('/cluster/registry');
    cy.then(() => {
      name = `oci-console-registry-${Date.now().toString(
        36
      )}-${Cypress._.random(100, 999)}`;
    });
  });

  afterEach(() => {
    if (!name) return;
    return candidateRequest({ url: detailURL(), failOnStatusCode: false })
      .then(({ status }) => {
        if (status === 404) return;
        expect(status).to.equal(200);
        return candidateRequest({
          method: 'DELETE',
          url: `${registries}/${name}`,
        })
          .its('status')
          .should('equal', 200);
      })
      .then(expectDeleted);
  });

  it(...testCase('集群管理-镜像仓库-添加-http-1').smoke().value(), () => {
    fillRegistry('http');
    cy.get('#form-item-col-tlsCheck:visible').should('not.exist');
    saveRegistry('http');
  });

  it(...testCase('集群管理-镜像仓库-添加-https-1').smoke().value(), () => {
    fillRegistry('https');
    expandCertificates();
    cy.readFile('cypress/config/harborCa').then((pem) => {
      const ca = pem.trim();
      cy.get(caInput).type(ca, {
        delay: 0,
        parseSpecialCharSequences: false,
      });
      saveRegistry('https', { ca });
    });
  });

  it(...testCase('集群管理-镜像仓库-添加-https-2').smoke().value(), () => {
    fillRegistry('https');
    expandCertificates();
    cy.get('#form-item-col-tlsCheck .ant-switch').should(
      'have.attr',
      'aria-checked',
      'true'
    );
    saveRegistry('https');
  });

  it(...testCase('集群管理-镜像仓库-添加-https-3').smoke().value(), () => {
    fillRegistry('https');
    expandCertificates();
    cy.formSwitchClick('tlsCheck');
    cy.get(`${caInput}:visible`).should('not.exist');
    saveRegistry('https', { skipVerify: true });
  });

  it('集群管理-镜像仓库-保存认证并隐藏密码', () => {
    fillRegistry('https');
    cy.formSwitchClick('authEnabled');
    const auth = { username: 'console-user', password: `test-${name}` };
    cy.formInput('registryUsername', auth.username);
    cy.get('#form-item-col-registryPassword input').type(auth.password, {
      log: false,
      parseSpecialCharSequences: false,
    });
    saveRegistry('https', { auth });
  });

  it(
    ...testCase('集群管理-镜像仓库-删除-http-docker-1').smoke().value(),
    () => {
      candidateRequest({
        method: 'POST',
        url: registries,
        body: {
          metadata: { name },
          scheme: 'http',
          host,
          repositoryPrefix: prefix(),
        },
      })
        .its('status')
        .should('equal', 201);
      cy.reload();
      cy.intercept({ method: 'DELETE', pathname: `${registries}/${name}` }).as(
        'deleteRegistry'
      );
      row().contains('button', getTitle('Delete')).click();
      cy.get('.ant-modal-confirm-btns:visible .ant-btn-primary').click();
      cy.wait('@deleteRegistry')
        .its('response.statusCode')
        .should('equal', 200);
      expectDeleted();
      row().should('not.exist');
    }
  );
});
