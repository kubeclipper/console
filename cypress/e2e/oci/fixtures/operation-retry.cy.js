/*
 * Copyright 2021 KubeClipper Authors.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import getTitle from '../../../support/common';
import {
  submitLogin,
  until,
  verifyCandidate,
} from '../../../support/oci-candidate';

const operations = '/apis/api/operations.kubeclipper.io/v1alpha1/operations';
const tasks = '/apis/api/operations.kubeclipper.io/v1alpha1/operationtasks';

describe('OCI candidate operation recovery', () => {
  beforeEach(verifyCandidate);

  it('[4-07] displays a failed upgrade and retries the original Operation', () => {
    const cluster = Cypress.env('ociRetryCluster');
    const name = Cypress.env('ociRetryOperation');
    expect(cluster, 'disposable cluster name').to.match(
      /^oci-console-retry-[a-z0-9-]+$/
    );
    expect(name, 'failed Operation name').to.match(/^[a-z0-9-]+$/);
    const path = `${operations}/${name}`;
    let token;
    let uid;
    let generation;
    const read = () =>
      cy.request({
        url: path,
        headers: { Authorization: `Bearer ${token}` },
        log: false,
      });
    const row = () => cy.contains('.ant-table-row', name, { timeout: 20000 });

    submitLogin(Cypress.env('username'), Cypress.env('password')).then(
      ({ body, statusCode }) => {
        expect(statusCode).to.equal(200);
        token = body.access_token;
        expect(Boolean(token), 'real login returned an access token').to.be
          .true;
      }
    );
    cy.then(read).then(({ body }) => {
      expect(body.spec.targetRef.name).to.equal(cluster);
      expect(body.spec.action).to.equal('UpgradeCluster');
      expect(body.status).to.include({ phase: 'Failed', reason: 'StepFailed' });
      uid = body.metadata.uid;
      generation = (body.spec.retryGeneration || 0) + 1;
      expect(uid).to.be.a('string').and.not.to.be.empty;
    });

    cy.visitPage('/cluster');
    cy.contains('.ant-table-row a', cluster).click();
    cy.clickByDetailTabs('Operation Log');
    row().contains(getTitle('Failed')).should('be.visible');
    cy.intercept({ method: 'GET', pathname: tasks }).as('operationTasks');
    row().contains('button', getTitle('ViewLog')).click();
    cy.get('.ant-modal-body:visible').should('be.visible');
    cy.wait('@operationTasks').then(({ request, response }) => {
      expect(new URL(request.url).searchParams.get('fieldSelector')).to.equal(
        `spec.operationRef.uid=${uid}`
      );
      expect(response.statusCode).to.equal(200);
      expect(response.body.items.some((task) => task.status.phase === 'Failed'))
        .to.be.true;
    });
    cy.get('.ant-modal-close:visible').click();

    cy.intercept('POST', `${path}/retry`).as('retryUpgrade');
    row().contains('button', getTitle('Retry')).click();
    cy.get('.ant-modal-confirm-btns:visible .ant-btn-primary').click();
    cy.wait('@retryUpgrade').then(({ request, response }) => {
      expect(request.body).to.include({ uid });
      expect(request.body.resourceVersion).to.be.a('string').and.not.to.be
        .empty;
      expect(response.statusCode).to.be.within(200, 299);
    });

    until(
      read,
      ({ body }) => {
        expect(body.metadata.uid).to.equal(uid);
        if (body.status.observedRetryGeneration !== generation) return false;
        expect(body.status.phase).not.to.be.oneOf([
          'Failed',
          'TimedOut',
          'Canceled',
        ]);
        return body.status.phase === 'Succeeded';
      },
      'the original upgrade succeeds after its retry is observed'
    );
    cy.reload();
    cy.clickByDetailTabs('Operation Log');
    row().contains(getTitle('Successful')).should('be.visible');
  });
});
