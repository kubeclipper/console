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

const rolePage = '/access/role';
const userPage = '/access/user';
const iam = '/apis/api/iam.kubeclipper.io/v1';
const roles = `${iam}/roles`;
const users = `${iam}/users`;
const roleAnnotation = 'iam.kubeclipper.io/role';
const aggregation = 'kubeclipper.io/aggregation-roles';
const clusterView = 'role-template-view-clusters';
const platformView = 'role-template-view-platform';
const internalRoles = [
  'platform-view',
  'platform-admin',
  'iam-manager',
  'cluster-manager',
];

const row = (name) => cy.get(`.ant-table-row[data-row-key="${name}"]`);
const detail = (collection, name) => `${collection}/${name}`;
const modalSubmit = () => cy.get('.ant-modal-footer:visible .ant-btn-primary');
function openRoleDetail(name) {
  const path = `${rolePage}/${name}`;
  row(name).find(`a[href="${path}"]`).click();
  cy.location('pathname').should('equal', path);
}

function openRowMenu(name) {
  row(name).find('.ant-dropdown-trigger').click();
}

function chooseMenuItem(label) {
  cy.contains(
    '.ant-dropdown-menu:visible .ant-dropdown-menu-item',
    getTitle(label)
  )
    .should('not.have.class', 'ant-dropdown-menu-item-disabled')
    .click();
}

function togglePermission(module, label) {
  cy.get(`[data-module="${module}"]`).click();
  cy.contains('.text > div', getTitle(label)).click();
}

function typePassword(password) {
  ['password', 'confirmPassword'].forEach((name) => {
    cy.get(`#form-item-col-${name} input`).type(password, {
      log: false,
      parseSpecialCharSequences: false,
    });
  });
}

function expectMissing(collection, name) {
  return candidateRequest({
    url: detail(collection, name),
    failOnStatusCode: false,
  })
    .its('status')
    .should('equal', 404);
}

function removeFixture(collection, name) {
  const url = detail(collection, name);
  return candidateRequest({ url, failOnStatusCode: false }).then(
    ({ status }) => {
      if (status === 404) return;
      expect(status).to.equal(200);
      return candidateRequest({ method: 'DELETE', url })
        .its('status')
        .should('equal', 200);
    }
  );
}

function recordAction(method, pathname) {
  cy.intercept({ method, pathname }).as('iamAction');
}

function expectAction(name) {
  cy.wait('@iamAction').then(({ response }) => {
    expect(response.statusCode).to.equal(200);
    if (name) expect(response.body.metadata.name).to.equal(name);
  });
}

describe('平台用户和角色', () => {
  let roleName;
  let extraRole;
  let userName;
  let password;

  function seedRole(name = roleName, templates = [clusterView]) {
    expectMissing(roles, name);
    candidateRequest({
      method: 'POST',
      url: roles,
      body: {
        apiVersion: 'iam.kubeclipper.io/v1',
        kind: 'GlobalRole',
        metadata: {
          name,
          annotations: { [aggregation]: JSON.stringify(templates) },
        },
      },
    })
      .its('body.metadata.name')
      .should('equal', name);
  }

  function seedUser(role = 'platform-view') {
    expectMissing(users, userName);
    candidateRequest({
      method: 'POST',
      url: users,
      body: {
        apiVersion: 'iam.kubeclipper.io/v1',
        kind: 'User',
        metadata: { name: userName, annotations: { [roleAnnotation]: role } },
        spec: { password, displayName: 'test-nickname' },
      },
    })
      .its('body.metadata.annotations')
      .should('have.property', roleAnnotation, role);
  }

  function createUser(role) {
    recordAction('POST', users);
    cy.contains('.table-header-btns button', getTitle('Create')).click();
    cy.formInput('name', userName);
    cy.formInput('displayName', 'test-nickname');
    cy.formSelect('role', role, null, false);
    typePassword(password);
    cy.formInput('phone', '18488888888');
    cy.formInput('email', 'console-tests@example.test');
    modalSubmit().click();
    expectAction(userName);
    row(userName).should('contain.text', role);
    return candidateRequest({ url: detail(users, userName) }).its('body');
  }

  function expectPermissions(templates) {
    candidateRequest({ url: detail(roles, roleName) })
      .its('body.metadata.annotations')
      .then((annotations) => {
        expect(JSON.parse(annotations[aggregation])).to.have.members(templates);
      });
  }

  beforeEach(() => {
    roleName = undefined;
    userName = undefined;
    openAuthenticatedPage(rolePage);
    cy.then(() => {
      const suffix = `${Date.now().toString(36)}-${Cypress._.random(
        1000,
        9999
      )}`;
      roleName = `oci-console-role-${suffix}`;
      extraRole = `${roleName}-extra`;
      userName = `oci-console-user-${suffix}`;
      password = `Kc!8Oci${Cypress._.random(100000, 999999)}`;
    });
  });

  afterEach(() => {
    if (!userName || !roleName) return;
    removeFixture(users, userName);
    removeFixture(roles, extraRole);
    removeFixture(roles, roleName);
  });

  it(...testCase('访问控制-角色-创建角色-1').smoke().value(), () => {
    recordAction('POST', roles);
    cy.contains(
      '.table-header-btns a, .table-header-btns button',
      getTitle('Create Role')
    ).click();
    cy.location('pathname').should('equal', `${rolePage}/create`);
    cy.formInput('name', roleName);
    togglePermission('Cluster Management', 'Cluster View');
    cy.get('.step-form-footer-btns .ant-btn-primary').click();
    expectAction(roleName);
    cy.location('pathname').should('equal', rolePage);
    row(roleName).should('be.visible');
    expectPermissions([clusterView]);
  });

  it(...testCase('访问控制-角色-查看角色-1').smoke().value(), () => {
    seedRole();
    cy.reload();
    internalRoles.forEach((name) => {
      row(name).contains('button', getTitle('Edit')).should('be.disabled');
    });
    cy.tableSearchText(roleName);
    row(roleName).contains('button', getTitle('Edit')).should('be.enabled');
    openRowMenu(roleName);
    ['Edit Permission', 'Delete'].forEach((label) => {
      cy.contains(
        '.ant-dropdown-menu:visible .ant-dropdown-menu-item',
        getTitle(label)
      ).should('not.have.class', 'ant-dropdown-menu-item-disabled');
    });
  });

  it(...testCase('访问控制-角色-编辑角色-1').smoke().value(), () => {
    seedRole();
    cy.reload();
    const description = 'Edited from the role list';
    recordAction('PUT', detail(roles, roleName));
    row(roleName).contains('button', getTitle('Edit')).click();
    cy.formInput('description', description);
    modalSubmit().click();
    expectAction(roleName);
    row(roleName).should('contain.text', description);
  });

  it(...testCase('访问控制-角色-编辑权限-1').smoke().value(), () => {
    seedRole(roleName, [clusterView, platformView]);
    cy.reload();
    recordAction('PUT', detail(roles, roleName));
    openRowMenu(roleName);
    chooseMenuItem('Edit Permission');
    togglePermission('Platform Setting', 'Platform View');
    modalSubmit().click();
    expectAction(roleName);
    expectPermissions([clusterView]);
  });

  it(...testCase('访问控制-角色-删除角色-2').smoke().value(), () => {
    seedRole();
    seedRole(extraRole);
    cy.reload();
    recordAction('DELETE', detail(roles, roleName));
    cy.intercept({ method: 'DELETE', pathname: detail(roles, extraRole) }).as(
      'deleteExtra'
    );
    [roleName, extraRole].forEach((name) =>
      row(name).find('input[type="checkbox"]').check()
    );
    const remove = getTitle('Delete') === '删除' ? /^删\s*除$/ : /^Delete$/;
    cy.contains('.table-header-btns button', remove).click();
    cy.get('.ant-modal-confirm-btns .ant-btn-primary').click();
    expectAction();
    cy.wait('@deleteExtra').its('response.statusCode').should('equal', 200);
    [roleName, extraRole].forEach((name) => {
      expectMissing(roles, name);
      row(name).should('not.exist');
    });
  });

  it(...testCase('访问控制-角色-删除角色-1').smoke().value(), () => {
    seedRole();
    cy.reload();
    recordAction('DELETE', detail(roles, roleName));
    openRowMenu(roleName);
    chooseMenuItem('Delete');
    cy.get('.ant-modal-confirm-btns .ant-btn-primary').click();
    expectAction();
    expectMissing(roles, roleName);
    row(roleName).should('not.exist');
  });

  it(...testCase('访问控制-角色-角色详情-编辑角色-1').smoke().value(), () => {
    seedRole();
    cy.reload();
    openRoleDetail(roleName);
    const description = 'Edited from role details';
    recordAction('PUT', detail(roles, roleName));
    cy.contains('button', getTitle('Edit')).click();
    cy.formInput('description', description);
    modalSubmit().click();
    expectAction(roleName);
    cy.contains('.ant-descriptions-item-content', description).should(
      'be.visible'
    );
  });

  it(...testCase('访问控制-角色-角色详情-权限列表-1').smoke().value(), () => {
    seedRole();
    cy.reload();
    openRoleDetail(roleName);
    recordAction('PUT', detail(roles, roleName));
    cy.contains('button.ant-dropdown-trigger', getTitle('More')).click();
    chooseMenuItem('Edit Permission');
    togglePermission('Platform Setting', 'Platform View');
    modalSubmit().click();
    expectAction(roleName);
    expectPermissions([clusterView, platformView]);
    cy.contains('.ant-card-body', getTitle('Platform Setting')).should(
      'be.visible'
    );
  });

  it(...testCase('访问控制-用户-创建用户-1').smoke().value(), () => {
    cy.visitPage(userPage);
    createUser('platform-view').then(({ metadata, spec }) => {
      expect(metadata.annotations[roleAnnotation]).to.equal('platform-view');
      expect(spec).to.include({
        displayName: 'test-nickname',
        email: 'console-tests@example.test',
        phone: '18488888888',
      });
    });
  });

  it(...testCase('访问控制-用户-创建用户-2').smoke().value(), () => {
    seedRole();
    cy.visitPage(userPage);
    createUser(roleName)
      .its('metadata.annotations')
      .should('have.property', roleAnnotation, roleName);
  });

  it(...testCase('访问控制-用户-查看用户-1').smoke().value(), () => {
    seedUser();
    cy.visitPage(userPage);
    cy.tableSearchText(userName);
    row(userName).contains('button', getTitle('Edit')).should('be.enabled');
    openRowMenu(userName);
    ['Reset Password', 'Delete'].forEach((label) => {
      cy.contains(
        '.ant-dropdown-menu:visible .ant-dropdown-menu-item',
        getTitle(label)
      ).should('not.have.class', 'ant-dropdown-menu-item-disabled');
    });
  });

  it(...testCase('访问控制-用户-编辑用户-1').smoke().value(), () => {
    seedUser();
    cy.visitPage(userPage);
    recordAction('PUT', detail(users, userName));
    row(userName).contains('button', getTitle('Edit')).click();
    cy.formInput('displayName', 'edited-nickname');
    cy.formSelect('role', 'cluster-manager', null, false);
    cy.formInput('phone', '18488888889');
    cy.formInput('email', 'console-edits@example.test');
    modalSubmit().click();
    expectAction(userName);
    row(userName)
      .should('contain.text', 'cluster-manager')
      .and('contain.text', 'console-edits@example.test');
    candidateRequest({ url: detail(users, userName) })
      .its('body')
      .then(({ metadata, spec }) => {
        expect(metadata.annotations[roleAnnotation]).to.equal(
          'cluster-manager'
        );
        expect(spec).to.include({
          displayName: 'edited-nickname',
          email: 'console-edits@example.test',
          phone: '18488888889',
        });
      });
  });

  it(...testCase('访问控制-角色-角色详情-授权用户-1').smoke().value(), () => {
    seedRole();
    seedUser(roleName);
    cy.reload();
    openRoleDetail(roleName);
    cy.intercept({
      method: 'GET',
      pathname: users,
      query: { role: roleName },
    }).as('authorizedUsers');
    cy.clickByDetailTabs('Authorized Users');
    cy.wait('@authorizedUsers')
      .its('response.body.items')
      .should((items) => {
        expect(items.map(({ metadata }) => metadata.name)).to.include(userName);
      });
    row(userName).should('be.visible');
  });

  it(...testCase('访问控制-用户-重置密码-1').smoke().value(), () => {
    seedUser();
    cy.visitPage(userPage);
    const newPassword = `${password}-2`;
    recordAction('PUT', `${detail(users, userName)}/password`);
    openRowMenu(userName);
    chooseMenuItem('Reset Password');
    typePassword(newPassword);
    modalSubmit().click();
    expectAction();
    [password, newPassword].forEach((attempt, index) => {
      cy.request({
        method: 'POST',
        url: '/apis/oauth/login',
        body: { username: userName, password: attempt },
        failOnStatusCode: false,
        log: false,
      })
        .its('status')
        .should('equal', index === 0 ? 401 : 200);
    });
  });

  it(...testCase('访问控制-用户-删除用户-1').smoke().value(), () => {
    seedUser();
    cy.visitPage(userPage);
    recordAction('DELETE', detail(users, userName));
    openRowMenu(userName);
    chooseMenuItem('Delete');
    cy.get('.ant-modal-confirm-btns .ant-btn-primary').click();
    expectAction();
    expectMissing(users, userName);
    row(userName).should('not.exist');
  });

  it(...testCase('访问控制-角色-角色详情-删除角色-1').smoke().value(), () => {
    seedRole();
    cy.reload();
    openRoleDetail(roleName);
    recordAction('DELETE', detail(roles, roleName));
    cy.contains('button.ant-dropdown-trigger', getTitle('More')).click();
    chooseMenuItem('Delete');
    cy.get('.ant-modal-confirm-btns .ant-btn-primary').click();
    expectAction();
    expectMissing(roles, roleName);
    cy.location('pathname').should('equal', rolePage);
    row(roleName).should('not.exist');
  });
});
