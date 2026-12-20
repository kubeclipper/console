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

const nodes = '/apis/api/core.kubeclipper.io/v1/nodes';
const disabledLabel = 'kubeclipper.io/nodeDisable';
const roleLabel = 'kubeclipper.io/nodeRole';
const hostLabel = 'kubeclipper.io/hostname';

describe('节点信息', () => {
  const id = Cypress.env('ociNodeID');
  const detailURL = `${nodes}/${id}`;
  const row = () => cy.get(`.ant-table-row[data-row-key="${id}"]`);
  let node;
  let restoreEnabled;

  function expectEnabled(enabled) {
    row()
      .find('.ant-badge-status-text')
      .should(($badges) => {
        expect(Array.from($badges, (badge) => badge.textContent)).to.include(
          getTitle(enabled ? 'Yes' : 'No')
        );
      });
  }

  function changeFromPage(action, enabled) {
    cy.intercept({
      method: 'PATCH',
      pathname: `${detailURL}/${action.toLowerCase()}`,
    }).as('changeAgent');
    cy.intercept({ method: 'GET', pathname: nodes }).as('updatedAgents');
    row().contains('button', getTitle(action)).click();
    cy.get('.ant-modal-confirm-btns:visible .ant-btn-primary').click();
    cy.wait('@changeAgent').then(({ response }) => {
      expect(response.statusCode, response.body?.reason).to.equal(200);
      expect(response.body.metadata.uid).to.equal(node.metadata.uid);
      expect(
        Object.hasOwn(response.body.metadata.labels, disabledLabel)
      ).to.equal(!enabled);
    });
    cy.wait('@updatedAgents').its('response.statusCode').should('equal', 200);
    expectEnabled(enabled);
  }

  beforeEach(() => {
    restoreEnabled = false;
    expect(id, 'assigned test Agent').to.match(/^[a-zA-Z0-9._-]+$/);
    openAuthenticatedPage('/node');
    candidateRequest({ url: detailURL }).then(({ body }) => {
      expect(body.metadata.name).to.equal(id);
      expect(body.metadata.uid).to.be.a('string').and.not.be.empty;
      expect(body.metadata.labels[hostLabel]).to.be.a('string').and.not.be
        .empty;
      expect(body.status.ipv4DefaultIP).to.be.a('string').and.not.be.empty;
      node = body;
    });
  });

  afterEach(() => {
    if (!restoreEnabled) return;
    candidateRequest({ url: detailURL }).then(({ body }) => {
      expect(body.metadata.uid).to.equal(node.metadata.uid);
      expect(body.metadata.labels).not.to.have.property(roleLabel);
      if (!Object.hasOwn(body.metadata.labels, disabledLabel)) return;
      return candidateRequest({ method: 'PATCH', url: `${detailURL}/enable` })
        .its('status')
        .should('equal', 200);
    });
    until(
      () => candidateRequest({ url: detailURL }),
      ({ body }) => !Object.hasOwn(body.metadata.labels, disabledLabel),
      'the assigned Agent did not return to Enabled',
      10000
    );
  });

  function prepareToggle() {
    cy.then(() => {
      expect(node.metadata.labels).not.to.have.property(roleLabel);
      expect(node.metadata.labels).not.to.have.property(disabledLabel);
      expect(node.status.conditions).to.satisfy((conditions) =>
        conditions.some(
          ({ type, status }) => type === 'Ready' && status === 'True'
        )
      );
      restoreEnabled = true;
    });
  }

  it(...testCase('节点信息-查看节点信息-1').smoke().value(), () => {
    cy.then(() => {
      const ip = node.status.ipv4DefaultIP;
      cy.intercept({
        method: 'GET',
        pathname: nodes,
        query: { fuzzy: `default-ip~${ip}` },
      }).as('filteredAgents');
      cy.get('.magic-input-wrapper input').type(`${ip}{enter}`);
      cy.wait('@filteredAgents').then(({ response }) => {
        expect(response.statusCode).to.equal(200);
        expect(
          response.body.items.map(({ metadata }) => metadata.name)
        ).to.include(id);
      });
      row().should('contain.text', ip);
      row()
        .find(`a[href="/node/${id}"]`)
        .should('have.text', node.metadata.labels[hostLabel]);
    });
  });

  it(...testCase('节点信息-查看节点详情-1').smoke().value(), () => {
    cy.intercept({ method: 'GET', pathname: detailURL }).as('agentDetail');
    row().find(`a[href="/node/${id}"]`).click();
    cy.location('pathname').should('equal', `/node/${id}`);
    cy.wait('@agentDetail').then(({ response }) => {
      expect(response.statusCode).to.equal(200);
      expect(response.body.metadata.uid).to.equal(node.metadata.uid);
      cy.checkDetailInfo('IP', node.status.ipv4DefaultIP);
    });
  });

  it(...testCase('节点信息-节点禁用-1').smoke().value(), () => {
    prepareToggle();
    expectEnabled(true);
    changeFromPage('Disable', false);
  });

  it(...testCase('节点信息-节点启用-1').smoke().value(), () => {
    prepareToggle();
    candidateRequest({ method: 'PATCH', url: `${detailURL}/disable` })
      .its('status')
      .should('equal', 200);
    cy.intercept({ method: 'GET', pathname: nodes }).as('reloadedAgents');
    cy.reload();
    cy.wait('@reloadedAgents').then(({ response }) => {
      expect(response.statusCode).to.equal(200);
      const names = response.body.items.map(({ metadata }) => metadata.name);
      expect(names).to.include(id);
    });
    expectEnabled(false);
    changeFromPage('Enable', true);
  });

  it(...testCase('节点信息-节点连接终端-1').smoke().value(), () => {
    row().contains('button', getTitle('Connect Terminal')).click();
    cy.then(() => {
      cy.get('#form-item-col-ip input')
        .should('be.disabled')
        .and('have.value', node.status.ipv4DefaultIP);
    });
    cy.get('#form-item-col-port input').should('have.value', '22');
    const cancel = getTitle('Cancel') === '取消' ? /^取\s*消$/ : /^Cancel$/;
    cy.contains('.ant-modal-footer:visible button', cancel).click();
    cy.get('.ant-modal:visible').should('not.exist');
  });
});
