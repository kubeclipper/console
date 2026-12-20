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
  openAuthenticatedPage,
  verifyCandidate,
} from '../../support/oci-candidate';

const providers = '/apis/api/core.kubeclipper.io/v1/cloudproviders';
const kubeconfig = 'apiVersion: v1';
const credentials = {
  privateKey: 'fixture-ssh-key',
  password: 'FixturePass24',
};

describe('OCI candidate kubeadm hosting form', () => {
  beforeEach(() => {
    verifyCandidate();
    openAuthenticatedPage('/cluster/hosting');
    cy.get('.table-header-btns button.ant-btn-primary')
      .should('have.length', 1)
      .click();
  });

  function selectAuth(field) {
    cy.get(`#form-item-col-sshType input[value="${field}"]`)
      .closest('label')
      .click();
  }

  function inputFor(field) {
    return `.ant-modal-body:visible [name="${field}"]:visible`;
  }

  ['privateKey', 'password'].forEach((selected) => {
    it(`[4-11] submits only the selected ${selected} SSH credential`, () => {
      const previous = selected === 'privateKey' ? 'password' : 'privateKey';
      const name = `oci-hosting-form-${Date.now()}`;
      const clusterName = `${name}-cluster`;
      cy.intercept({ method: 'POST', pathname: providers }, (request) => {
        request.destroy();
      }).as('providerAttempt');

      cy.formInput('name', name);
      cy.formSelect('region', 'default');
      cy.formInput('user', 'fixture-user');
      cy.formInput('clusterName', clusterName);
      selectAuth(previous);
      cy.get(inputFor(previous)).type(credentials[previous], { log: false });
      selectAuth(selected);
      cy.get(inputFor(previous)).should('not.exist');
      cy.get(inputFor(selected)).type(credentials[selected], { log: false });
      cy.get('.ant-modal-body:visible .ace_editor').click();
      cy.focused()
        .should('have.class', 'ace_text-input')
        .type(kubeconfig, { force: true, parseSpecialCharSequences: false });
      cy.get('.ant-modal-body:visible .ace_content').should(
        'contain.text',
        kubeconfig
      );
      cy.get('.ant-modal-footer:visible .ant-btn-primary').click();

      cy.wait('@providerAttempt').then(({ request }) => {
        const { metadata, type, region, config, ssh } = request.body;
        expect(metadata.name).to.equal(name);
        expect(type).to.equal('kubeadm');
        expect(region).to.equal('default');
        expect(config.clusterName).to.equal(clusterName);
        expect(atob(config.kubeConfig)).to.equal(kubeconfig);
        expect(ssh).to.include({ user: 'fixture-user', port: 22 });
        expect(atob(ssh[selected])).to.equal(credentials[selected]);
        expect(ssh[previous] || '').to.equal('');
      });
    });
  });
});
