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
describe('The Error Page', () => {
  it('renders the unknown route and returns to the login page', () => {
    cy.visit('/oci-console-unknown-route', {
      onBeforeLoad: (win) => {
        win.localStorage.removeItem('token');
        win.localStorage.removeItem('user');
      },
    });
    cy.get('.ant-result-404 .ant-result-title')
      .should('be.visible')
      .and('have.text', '404');
    cy.get('.ant-result-extra a[href="/"]').click();
    cy.location('pathname').should('equal', '/auth/login');
    cy.get('#normal_login_username').should('be.visible');
  });
});
