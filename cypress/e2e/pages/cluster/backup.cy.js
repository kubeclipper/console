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
} from '../../../support/oci-candidate';

const page = '/cluster/backup-point';
const points = '/apis/api/core.kubeclipper.io/v1/backuppoints';
const fsConfig = { backupRootDir: '/var/tmp/kc-console-backup-space' };
const s3Config = {
  bucket: 'console-backup-test',
  endpoint: '192.0.2.20:9000',
  accessKeyID: 'console-test',
  accessKeySecret: 'ConsoleTest124',
};

const variants = [
  {
    type: 'FS',
    number: 1,
    config: fsConfig,
    details: [fsConfig.backupRootDir],
  },
  {
    type: 'S3',
    number: 2,
    config: s3Config,
    details: [s3Config.bucket, s3Config.endpoint],
  },
];

variants.forEach(({ type, number, config, details }) => {
  const storageType = type.toLowerCase();
  const configKey = `${storageType}Config`;
  const storedConfig =
    type === 'S3' ? { ...config, region: 'eu-central-1', ssl: true } : config;

  describe(`${type} 备份空间`, () => {
    let name;
    let uid;

    const url = () => `${points}/${name}`;
    const row = () => cy.get(`.ant-table-row[data-row-key="${name}"]`);
    const read = () =>
      candidateRequest({ url: url(), failOnStatusCode: false });

    function remember({ status, body }) {
      expect(status).to.equal(200);
      expect(body.metadata.name).to.equal(name);
      expect(body.metadata.uid).to.be.a('string').and.not.be.empty;
      uid = body.metadata.uid;
    }

    function seedPoint() {
      candidateRequest({
        method: 'POST',
        url: points,
        body: {
          metadata: { name },
          storageType,
          description: 'Temporary backup space',
          [configKey]: storedConfig,
        },
      }).then(remember);
      cy.reload();
    }

    function checkSaved(expectedConfig, description) {
      return read().then(({ status, body }) => {
        expect(status).to.equal(200);
        expect(body.metadata.uid).to.equal(uid);
        expect(body.storageType).to.equal(storageType);
        expect(body[configKey]).to.deep.include(expectedConfig);
        if (description) expect(body.description).to.equal(description);
      });
    }

    function rowAction(title) {
      row().contains('button', getTitle(title)).click();
    }

    beforeEach(() => {
      const suffix = Cypress._.random(0, 36 ** 4 - 1)
        .toString(36)
        .padStart(4, '0');
      name = `${storageType}-${Date.now().toString(36).slice(-5)}${suffix}`;
      uid = undefined;
      openAuthenticatedPage(page);
      read().its('status').should('equal', 404);
    });

    afterEach(() => {
      if (!uid) return;
      read().then(({ status, body }) => {
        if (status === 404) return;
        expect(status).to.equal(200);
        expect(body.metadata.uid).to.equal(uid);
        candidateRequest({ method: 'DELETE', url: url() })
          .its('status')
          .should('equal', 200);
      });
    });

    it(...testCase(`集群管理-备份空间-创建-${number}`).smoke().value(), () => {
      cy.intercept({ method: 'POST', pathname: points }).as('createPoint');
      cy.get('.table-header-btns button.ant-btn-primary')
        .should('have.length', 1)
        .click();
      cy.formInput('name', name);
      cy.formSelect('storageType', type);
      Object.entries(config).forEach(([field, value]) => {
        cy.get(`.ant-modal-body:visible [name="${field}"]`).type(value, {
          log: field !== 'accessKeySecret',
        });
      });
      cy.get('.ant-modal-footer:visible .ant-btn-primary').click();
      cy.wait('@createPoint').then(({ request, response }) => {
        remember({ status: response.statusCode, body: response.body });
        expect(request.body[configKey]).to.deep.include(config);
      });
      checkSaved(config);
      row().should('contain.text', storageType);
    });

    it(...testCase(`集群管理-备份空间-查看-${number}`).smoke().value(), () => {
      seedPoint();
      row().find('button.ant-table-row-expand-icon').click();
      details.forEach((detail) => {
        row().next('.ant-table-expanded-row').should('contain.text', detail);
      });
    });

    it(
      ...testCase(`集群管理-备份空间-编辑备份空间-${number}`).smoke().value(),
      () => {
        seedPoint();
        const description = 'Updated backup space';
        const credentials =
          type === 'S3'
            ? {
                accessKeyID: 'console-rotated',
                accessKeySecret: 'ConsoleTest542',
              }
            : {};
        cy.intercept({ method: 'PUT', pathname: url() }).as('updatePoint');
        rowAction('Edit');
        cy.formInput('description', description);
        Object.entries(credentials).forEach(([field, value]) => {
          cy.get(`.ant-modal-body:visible [name="${field}"]`)
            .clear({ log: false })
            .type(value, { log: false });
        });
        cy.get('.ant-modal-footer:visible .ant-btn-primary').click();
        cy.wait('@updatePoint').its('response.statusCode').should('equal', 200);
        checkSaved({ ...storedConfig, ...credentials }, description);
        row().should('contain.text', description);
      }
    );

    it(...testCase(`集群管理-备份空间-删除-${number}`).smoke().value(), () => {
      seedPoint();
      cy.intercept({ method: 'DELETE', pathname: url() }).as('deletePoint');
      rowAction('Delete');
      cy.get('.ant-modal-confirm-btns:visible .ant-btn-primary').click();
      cy.wait('@deletePoint').its('response.statusCode').should('equal', 200);
      read().its('status').should('equal', 404);
      row().should('not.exist');
    });
  });
});
