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
import { openAuthenticatedPage } from '../../../support/oci-candidate';

const core = '/apis/api/core.kubeclipper.io/v1';
const regions = `${core}/regions`;
const nodes = `${core}/nodes`;
const region = 'default';
const regionLabel = 'topology.kubeclipper.io/region';

describe('The Region Page', () => {
  const id = Cypress.env('ociNodeID');
  const regionLink = `.ant-table-row a[href="/region/${region}"]`;
  const nodeLink = `.ant-table-row a[href="/node/${id}"]`;

  function openRegionNodes() {
    expect(id, 'assigned test Agent').to.match(/^[a-zA-Z0-9._-]+$/);
    cy.intercept({
      method: 'GET',
      pathname: nodes,
      query: { labelSelector: `${regionLabel}=${region}` },
    }).as('regionNodes');
    cy.get(regionLink).click();
    cy.location('pathname').should('equal', `/region/${region}`);
    cy.contains('[role="tab"]', getTitle('Node List')).click();
    return cy.wait('@regionNodes').then(({ response }) => {
      expect(response.statusCode).to.equal(200);
      const selected = response.body.items.find(
        ({ metadata }) => metadata.name === id
      );
      expect(selected, 'assigned Agent in the Region response').to.exist;
      expect(selected.metadata.labels[regionLabel]).to.equal(region);
      return selected;
    });
  }

  beforeEach(() => {
    cy.intercept({ method: 'GET', pathname: regions }).as('regions');
    openAuthenticatedPage('/region');
    cy.wait('@regions').then(({ response }) => {
      expect(response.statusCode).to.equal(200);
      expect(
        response.body.items.map(({ metadata }) => metadata.name)
      ).to.include(region);
    });
  });

  it(...testCase('区域管理-查看区域-1').smoke().value(), () => {
    cy.get(regionLink).should('be.visible').and('have.text', region);
  });

  it(...testCase('区域管理-区域详情-查看节点列表-1').smoke().value(), () => {
    openRegionNodes().then((node) => {
      cy.get(nodeLink).should(
        'have.text',
        node.metadata.labels['kubeclipper.io/hostname']
      );
      cy.get(nodeLink)
        .closest('tr')
        .should('contain.text', node.status.ipv4DefaultIP);
      cy.get(nodeLink)
        .closest('tr')
        .contains('button', getTitle('Connect Terminal'))
        .should('be.enabled');
    });
  });

  it(...testCase('区域管理-区域详情-查看节点详情-1').smoke().value(), () => {
    openRegionNodes().then((node) => {
      cy.intercept({ method: 'GET', pathname: `${nodes}/${id}` }).as(
        'regionAgentDetail'
      );
      cy.get(nodeLink).click();
      cy.location('pathname').should('equal', `/node/${id}`);
      cy.wait('@regionAgentDetail').then(({ response }) => {
        expect(response.statusCode).to.equal(200);
        expect(response.body.metadata.uid).to.equal(node.metadata.uid);
      });
      cy.checkDetailInfo('IP', node.status.ipv4DefaultIP);
      cy.get('.detail-card-item').first().should('contain.text', region);
    });
  });
});
