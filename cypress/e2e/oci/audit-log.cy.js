/*
 * Copyright 2021 KubeClipper Authors.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import getTitle from '../../support/common';
import {
  candidateRequest,
  openAuthenticatedPage,
  until,
  verifyCandidate,
} from '../../support/oci-candidate';

const core = '/api/core.kubeclipper.io/v1';
const registries = `/apis${core}/registries`;
const auditEvents = '/apis/api/audit.kubeclipper.io/v1/events';

describe('OCI candidate operation log', () => {
  let registry;

  before(verifyCandidate);

  afterEach(() => {
    if (!registry) return;
    candidateRequest({
      method: 'DELETE',
      url: `${registries}/${registry}`,
    })
      .its('status')
      .should('equal', 200);
  });

  it('[4-07, 4-14] renders the actual Registry update and its actor in the operation log', () => {
    const name = `oci-audit-${Date.now().toString(36)}-${Cypress._.random(
      100,
      999
    )}`;
    const requestURI = `${core}/registries/${name}`;
    const actor = Cypress.env('username');
    openAuthenticatedPage('/audit/operation-log', false);
    candidateRequest({
      method: 'POST',
      url: registries,
      body: {
        metadata: { name },
        host: '127.0.0.1:1',
        scheme: 'http',
        repositoryPrefix: 'before',
      },
    }).then(({ status, body }) => {
      registry = name;
      expect(status).to.equal(201);
      expect(body.metadata.name).to.equal(name);
      return candidateRequest({
        method: 'PUT',
        url: `/apis${requestURI}`,
        body: { ...body, repositoryPrefix: 'after' },
      }).then((updated) => {
        expect(updated.status).to.equal(200);
        expect(updated.body.metadata.uid).to.equal(body.metadata.uid);
        expect(updated.body.repositoryPrefix).to.equal('after');
      });
    });

    until(
      () =>
        candidateRequest({
          url: auditEvents,
          qs: { paging: 'limit=100,page=1' },
        }).then(({ body }) => ({
          event: body.items.find(
            (event) =>
              event.requestURI === requestURI && event.verb === 'update'
          ),
        })),
      ({ event }) => Boolean(event),
      'the current Registry update was not recorded',
      60000
    ).then(({ event }) => {
      expect(event.resourceName).to.equal(name);
      expect(event.username).to.equal(actor);
      expect(event.success).to.equal(true);

      cy.intercept({ method: 'GET', pathname: auditEvents }).as('operationLog');
      cy.reload();
      cy.wait('@operationLog').its('response.statusCode').should('equal', 200);
      cy.get(`.ant-table-row[data-row-key="${event.metadata.name}"]`)
        .should('contain.text', requestURI)
        .within(() => {
          cy.contains('td', /^update$/).then(([$cell]) => {
            $cell.scrollIntoView({ block: 'nearest', inline: 'center' });
          });
          cy.contains('td', /^update$/).should('be.visible');
          cy.contains(
            'td',
            new RegExp(`^${Cypress._.escapeRegExp(name)}$`)
          ).should('exist');
          cy.contains('td', /^registries$/).should('exist');
          const actorName = new RegExp(`^${Cypress._.escapeRegExp(actor)}$`);
          cy.contains('td', actorName).then(([$cell]) => {
            $cell.scrollIntoView({ block: 'nearest', inline: 'center' });
          });
          cy.contains('td', actorName).should('be.visible');
          cy.contains('td', getTitle('Success')).should(
            'have.text',
            getTitle('Success')
          );
        });
    });
  });
});
