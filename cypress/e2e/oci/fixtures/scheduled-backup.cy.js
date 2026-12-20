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
import moment from 'moment';
import getTitle from '../../../support/common';
import {
  candidateRequest,
  openAuthenticatedPage,
  until,
  verifyCandidate,
} from '../../../support/oci-candidate';

const core = '/apis/api/core.kubeclipper.io/v1';
const schedules = `${core}/cronbackups`;
const enabledLabel = 'kubeclipper.io/cronBackupEnable';
const disabledLabel = 'kubeclipper.io/cronBackupDisable';

const cronTime = (time) => `${time.minute()} ${time.hour()} * * *`;

describe('OCI candidate scheduled backup', () => {
  const cluster = Cypress.env('ociManagedCluster');
  const backupPoint = Cypress.env('ociBackupPoint');
  let name;

  const scheduleURL = () => `${schedules}/${name}`;
  const row = () => cy.contains('.ant-table-row', name);
  const save = () =>
    cy.get('.ant-modal-footer:visible .ant-btn-primary').click();

  function openSchedules() {
    cy.intercept({ method: 'GET', pathname: `${core}/clusters/${cluster}` }).as(
      'scheduleCluster'
    );
    cy.intercept({ method: 'GET', pathname: schedules }).as('schedules');
    cy.contains('.ant-table-row a', cluster).click();
    cy.wait('@scheduleCluster').then(({ response }) => {
      expect(response.statusCode).to.equal(200);
      expect(response.body.status.phase).to.equal('Running');
    });
    cy.clickByDetailTabs('Scheduled Backup');
    cy.wait('@schedules').its('response.statusCode').should('equal', 200);
  }

  function beginSchedule() {
    cy.intercept('POST', schedules).as('createSchedule');
    openSchedules();
    cy.get('.table-header-btns:visible button.ant-btn-primary')
      .should('have.length', 1)
      .and('be.enabled')
      .click();
    cy.get('.ant-modal-body:visible').should('contain.text', backupPoint);
    cy.formInput('name', name);
  }

  function seedSchedule() {
    const original = cronTime(moment().add(8, 'hours'));
    return candidateRequest({
      method: 'POST',
      url: schedules,
      body: {
        metadata: { name },
        spec: { clusterName: cluster, schedule: original, maxBackupNum: 2 },
      },
    }).then(({ body, status }) => {
      expect(status).to.equal(200);
      expect(body.metadata.uid).to.be.a('string').and.not.be.empty;
      expect(body.spec.schedule).to.equal(original);
      return body.metadata.uid;
    });
  }

  function expectSchedule(check) {
    return candidateRequest({ url: scheduleURL() }).then(({ body, status }) => {
      expect(status).to.equal(200);
      expect(body.metadata.name).to.equal(name);
      expect(body.spec.clusterName).to.equal(cluster);
      check(body);
    });
  }

  function pickTime(field, time) {
    const input = `#form-item-col-${field} input:visible`;
    const picker = '.ant-picker-dropdown:visible';
    const withDate = field === 'date';
    cy.get(input).click();
    if (withDate) {
      cy.get(`${picker} td[title="${time.format('YYYY-MM-DD')}"]`).click();
    }
    const columns = withDate ? ['HH', 'mm', 'ss'] : ['HH', 'mm'];
    columns.forEach((format, index) => {
      const label = new RegExp(`^${time.format(format)}$`);
      cy.get(`${picker} .ant-picker-time-panel-column`)
        .eq(index)
        .contains('li', label)
        .click();
    });
    cy.get(`${picker} .ant-picker-ok button`).click();
    cy.get(input).should(
      'have.value',
      time.format(withDate ? 'YYYY-MM-DD HH:mm:ss' : 'HH:mm')
    );
  }

  function confirmRowAction(action, method, url) {
    cy.intercept(method, url).as('scheduleAction');
    cy.get('.ant-dropdown:visible').should('not.exist');
    row().find('.ant-dropdown-trigger').click();
    const menuItems = '.ant-dropdown-menu-item:visible';
    const title = getTitle(action);
    cy.get(menuItems).should(($items) => {
      const labels = [...$items].map((item) => item.textContent.trim());
      expect(labels, 'visible schedule actions').to.include(title);
    });
    cy.contains(menuItems, title).click();
    cy.get('.ant-modal-confirm-btns:visible .ant-btn-primary').click();
    cy.wait('@scheduleAction').its('response.statusCode').should('equal', 200);
    cy.wait('@schedules').its('response.statusCode').should('equal', 200);
  }

  before(verifyCandidate);

  beforeEach(() => {
    name = undefined;
    expect(cluster).to.match(/^oci-console-managed-[a-z0-9-]+$/);
    expect(backupPoint).to.match(/^oci-console-backup-[a-z0-9-]+$/);
    openAuthenticatedPage('/cluster');
    candidateRequest({ url: `${core}/clusters/${cluster}` }).then(
      ({ body }) => {
        expect(body.status.phase).to.equal('Running');
        expect(body.metadata.labels['kubeclipper.io/backupPoint']).to.equal(
          backupPoint
        );
        name = `oci-console-cron-${Date.now().toString(36)}-${Cypress._.random(
          100,
          999
        )}`;
      }
    );
  });

  afterEach(() => {
    if (!name) return;
    return candidateRequest({ method: 'DELETE', url: scheduleURL() })
      .its('status')
      .should('equal', 200);
  });

  it('[4-07, 2.5-05] saves a single future run from the scheduled backup form', () => {
    const runAt = moment().add(1, 'day').startOf('minute');
    beginSchedule();
    cy.get('#form-item-col-type .ant-select-selector').click();
    cy.contains(
      '.ant-select-dropdown:visible .ant-select-item-option',
      getTitle('OnlyOnce')
    ).click();
    pickTime('date', runAt);
    save();
    cy.wait('@createSchedule').its('response.statusCode').should('equal', 200);
    expectSchedule(({ spec }) => {
      expect(new Date(spec.runAt).toISOString()).to.equal(runAt.toISOString());
      expect(spec.schedule).to.be.undefined;
    });
    row().should('contain.text', getTitle('OnlyOnce'));
  });

  it('[4-07, 2.5-06, 2.5-08] saves a daily schedule and its retention limit', () => {
    const time = moment().add(12, 'hours');
    beginSchedule();
    cy.get('#form-item-col-cycle .ant-select-selection-item').should(
      'have.text',
      getTitle('Every Day')
    );
    pickTime('time', time);
    cy.formInput('maxBackupNum', '2');
    save();
    cy.wait('@createSchedule').its('response.statusCode').should('equal', 200);
    expectSchedule(({ spec }) => {
      expect(spec.schedule).to.equal(cronTime(time));
      expect(spec.maxBackupNum).to.equal(2);
    });
    row()
      .should('contain.text', getTitle('Every Day'))
      .and('contain.text', time.format('HH:mm'));
  });

  it('[4-07] edits the time of the existing schedule', () => {
    const time = moment().add(12, 'hours');
    seedSchedule().then((uid) => {
      openSchedules();
      cy.intercept('PUT', scheduleURL()).as('editSchedule');
      row().contains('.ant-btn', getTitle('Edit')).click();
      pickTime('time', time);
      save();
      cy.wait('@editSchedule').its('response.statusCode').should('equal', 200);
      expectSchedule(({ metadata, spec }) => {
        expect(metadata.uid).to.equal(uid);
        expect(spec.schedule).to.equal(cronTime(time));
        expect(spec.maxBackupNum).to.equal(2);
      });
      row().should('contain.text', time.format('HH:mm'));
    });
  });

  it('[4-07, 2.5-07] disables and re-enables the selected schedule', () => {
    seedSchedule().then((uid) => {
      openSchedules();
      confirmRowAction('Disable', 'PATCH', `${scheduleURL()}/disable`);
      expectSchedule(({ metadata }) => {
        expect(metadata.uid).to.equal(uid);
        expect(metadata.labels).to.have.property(disabledLabel);
      });
      row().contains('td', getTitle('No')).should('be.visible');
      confirmRowAction('Enable', 'PATCH', `${scheduleURL()}/enable`);
      expectSchedule(({ metadata }) => {
        expect(metadata.uid).to.equal(uid);
        expect(metadata.labels).to.have.property(enabledLabel);
      });
      row().should('contain.text', getTitle('Yes'));
    });
  });

  it('[4-07] deletes the selected schedule and removes its row', () => {
    seedSchedule();
    openSchedules();
    confirmRowAction('Delete', 'DELETE', scheduleURL());
    until(
      () => candidateRequest({ url: scheduleURL(), failOnStatusCode: false }),
      ({ status }) => status === 404,
      'the selected schedule was not deleted',
      10000
    );
    row().should('not.exist');
  });
});
