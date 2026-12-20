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
  openAuthenticatedPage,
  openClusterAction,
  until,
  verifyCandidate,
} from '../../../support/oci-candidate';

const core = '/apis/api/core.kubeclipper.io/v1';
const clusters = `${core}/clusters`;
const operations = '/apis/api/operations.kubeclipper.io/v1alpha1/operations';
const operationLabel = 'kubeclipper.io/operation-name';

describe('OCI candidate backup and restore', () => {
  const name = Cypress.env('ociManagedCluster');
  const point = Cypress.env('ociBackupPoint');
  const cluster = `${clusters}/${name}`;
  const backups = `${cluster}/backups`;
  let clusterUID;

  function read(url, { allowNotFound = false } = {}) {
    return cy.window({ log: false }).then((win) => {
      const { token } = JSON.parse(win.localStorage.getItem('token')).value;
      return cy
        .request({
          url,
          headers: { Authorization: `Bearer ${token}` },
          failOnStatusCode: !allowNotFound,
          log: false,
        })
        .then(({ status, body }) => {
          if (allowNotFound && status === 404) return null;
          expect(status).to.equal(200);
          return body;
        });
    });
  }

  function waitForOperation(name, action) {
    expect(name, 'Operation name').to.be.a('string').and.not.be.empty;
    return until(
      () =>
        read(`${operations}/${name}`, { allowNotFound: true }).then((op) => {
          if (!op) return null;
          const { spec, status } = op;
          expect(spec.targetRef.uid).to.equal(clusterUID);
          expect(spec.action).to.equal(action);
          expect(status.phase).not.to.be.oneOf([
            'Failed',
            'Canceled',
            'TimedOut',
          ]);
          return status.phase;
        }),
      (phase) => phase === 'Succeeded',
      `${action} did not succeed`
    );
  }

  beforeEach(() => {
    verifyCandidate();
    expect(name, 'disposable AIO cluster').to.match(
      /^oci-console-managed-[a-z0-9-]+$/
    );
    expect(point, 'disposable backup point').to.match(
      /^oci-console-backup-[a-z0-9-]+$/
    );
    openAuthenticatedPage('/cluster');
    read(cluster).then(({ metadata, masters, status, workers }) => {
      expect(status.phase).to.equal('Running');
      expect(masters).to.have.length(1);
      expect(workers || []).to.be.empty;
      expect(metadata.labels['kubeclipper.io/backupPoint']).to.equal(point);
      expect(metadata.uid).to.be.a('string').and.not.be.empty;
      clusterUID = metadata.uid;
    });
  });

  it('[4-07] creates a snapshot with a long name and lists it as available', () => {
    const snapshot = `oci-console-backup-restore-check-${Date.now()}`;
    cy.intercept('POST', backups).as('createBackup');
    openClusterAction(name, 'Backup and recovery', 'Backup Cluster');
    cy.get('.ant-modal-body:visible').should('contain.text', point);
    cy.get('#form-item-col-name input').type(snapshot);
    cy.get('.ant-modal-footer:visible .ant-btn-primary').click();
    cy.wait('@createBackup').then(({ request, response }) => {
      expect(request.body.metadata.name).to.equal(snapshot);
      expect(response.statusCode).to.equal(200);
      const backupName = response.body.metadata.name;
      expect(backupName).to.include(snapshot);
      expect(backupName.length).to.be.greaterThan(63);
      expect(response.body.backupPointName).to.equal(point);
      waitForOperation(response.headers['x-operation-name'], 'BackupCluster');
      until(
        () => read(`${core}/backups/${backupName}`),
        ({ backupStatus }) => backupStatus.status === 'available',
        'snapshot did not become available'
      );
      cy.contains('.ant-table-row a', name).click();
      cy.clickByDetailTabs('BackUp');
      cy.contains('.ant-table-row', backupName)
        .should('contain.text', point)
        .and('contain.text', getTitle('Available'));
    });
  });

  it('[4-07] restores the selected existing snapshot', () => {
    const snapshot = Cypress.env('ociRestoreSnapshot');
    expect(snapshot, 'disposable restore snapshot')
      .to.be.a('string')
      .and.satisfy((value) => value.startsWith(`${name}-oci-console-restore-`));
    read(`${core}/backups/${snapshot}`).then((backup) => {
      expect(backup.backupStatus.status).to.equal('available');
      expect(backup.backupPointName).to.equal(point);
      expect(backup.metadata.labels['kubeclipper.io/cluster']).to.equal(name);
    });
    cy.intercept('POST', `${cluster}/recovery`, (request) => {
      if (request.body.useBackupName !== snapshot) {
        request.destroy();
      }
    }).as('restoreBackup');
    openClusterAction(name, 'Backup and recovery', 'Restore Cluster');
    cy.get('.ant-modal-body:visible .ant-table-row').should(($rows) => {
      expect($rows.length, 'available snapshot choices').to.be.greaterThan(1);
      expect($rows.first().text(), 'first snapshot in the list').not.to.include(
        snapshot
      );
    });
    cy.contains('.ant-modal-body:visible .ant-table-row', snapshot).within(
      () => {
        cy.contains(getTitle('Available')).should('be.visible');
        cy.get('input[type=radio]').check().should('be.checked');
      }
    );
    cy.get('.ant-modal-footer:visible .ant-btn-primary').click();
    cy.wait('@restoreBackup').then(({ request, response }) => {
      expect(request.body.useBackupName).to.equal(snapshot);
      expect(response.statusCode).to.equal(200);
      expect(response.body.useBackupName).to.equal(snapshot);
      waitForOperation(
        response.body.metadata.labels[operationLabel],
        'RecoveryCluster'
      );
    });
    until(
      () => read(cluster),
      ({ status }) => status.phase === 'Running',
      'cluster did not return to Running after restore'
    );
    cy.reload();
    cy.contains('.ant-table-row', name).should(
      'contain.text',
      getTitle('Running')
    );
  });

  it('[4-07] deletes the selected snapshot from the cluster details', () => {
    const snapshot = Cypress.env('ociDeleteSnapshot');
    expect(snapshot, 'disposable snapshot for deletion')
      .to.be.a('string')
      .and.satisfy((value) => value.startsWith(`${name}-oci-console-delete-`));
    const path = `${core}/backups/${snapshot}`;
    read(path).then((backup) => {
      expect(backup.backupStatus.status).to.equal('available');
      expect(backup.backupPointName).to.equal(point);
      expect(backup.metadata.labels['kubeclipper.io/cluster']).to.equal(name);
    });

    cy.intercept({ method: 'DELETE', pathname: `${backups}/${snapshot}` }).as(
      'deleteSnapshot'
    );
    cy.contains('.ant-table-row a', name).click();
    cy.clickByDetailTabs('BackUp');
    const row = () => cy.contains('.ant-table-row', snapshot);
    row().scrollIntoView();
    row().find('.ant-dropdown-trigger').click();
    cy.contains(
      '.ant-dropdown:visible .ant-dropdown-menu-item button',
      getTitle('Delete')
    )
      .should('be.visible')
      .click();
    cy.get('.ant-modal-confirm-btns:visible .ant-btn-primary').click();
    cy.wait('@deleteSnapshot').its('response.statusCode').should('equal', 200);
    until(
      () => read(path, { allowNotFound: true }),
      (backup) => backup === null,
      'snapshot did not disappear after deletion'
    );
    cy.reload();
    row().should('not.exist');
  });
});
