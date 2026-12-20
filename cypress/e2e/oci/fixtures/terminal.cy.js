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
  openAuthenticatedPage,
  verifyCandidate,
} from '../../../support/oci-candidate';

describe('OCI candidate node terminal', () => {
  const ip = Cypress.env('ociTerminalNodeIP');
  const username = Cypress.env('ociTerminalUsername');
  const password = Cypress.env('ociTerminalPassword');
  const terminal = 'kubernetes-container-terminal';

  beforeEach(() => {
    verifyCandidate();
    expect(Boolean(ip && username && password), 'dedicated SSH fixture').to.be
      .true;
    openAuthenticatedPage('/node');
    cy.tableSearchText(ip);
  });

  function connect(credential) {
    cy.contains('.ant-table-row', ip, { timeout: 20000 })
      .contains('button', getTitle('Connect Terminal'))
      .click();
    cy.get('#form-item-col-username input').type(username, {
      log: false,
      parseSpecialCharSequences: false,
    });
    cy.get('#form-item-col-password input').type(credential, {
      log: false,
      parseSpecialCharSequences: false,
    });
    cy.get('.ant-modal-footer:visible .ant-btn-primary').click();
    cy.get('.terminal-modal-wrpper .ant-modal-confirm-title').should(
      'contain',
      ip
    );
  }

  it('[4-12a] runs a real SSH command in the terminal and opens a fresh session', () => {
    for (const session of ['first', 'second']) {
      const nonce = Cypress._.random(100000, 999999);
      connect(password);
      cy.get(`${terminal} .xterm-helper-textarea`, {
        timeout: 20000,
      })
        .should('be.enabled')
        .type(`printf 'kc-%s-%s\\n' ${session} ${nonce}{enter}`, {
          force: true,
        });
      cy.contains(
        `${terminal} .xterm-accessibility-tree`,
        `kc-${session}-${nonce}`,
        { timeout: 20000 }
      ).should('exist');
      cy.get('.terminal-modal-wrpper .ant-modal-confirm-title button').click();
      cy.get('.terminal-modal-wrpper').should('not.exist');
    }
  });

  it('[4-12a] displays the SSH rejection and leaves input disabled for wrong credentials', () => {
    const wrongPassword = `invalid-${Cypress._.random(100000, 999999)}`;
    expect(
      password !== wrongPassword,
      'negative credential differs from fixture'
    ).to.be.true;
    connect(wrongPassword);
    cy.contains(
      `${terminal} .xterm-accessibility-tree`,
      'username or password incorrect',
      { timeout: 20000 }
    ).should('exist');
    cy.get(`${terminal} .xterm-helper-textarea`).should('be.disabled');
  });
});
