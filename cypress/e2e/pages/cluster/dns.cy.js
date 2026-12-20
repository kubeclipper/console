const path = '/cluster/dns';
const enabledCase = Cypress.env('dnsManagement') === true ? it : it.skip;
const t = (key) => Cypress.env('translate')?.[key] || key;

describe('Cluster DNS management', () => {
  enabledCase('creates a domain and an apex record, handles a stale edit, and deletes both', () => {
    const domain = `dns-e2e-${Date.now()}.test`;
    cy.login(path);
    cy.contains('button', t('Create DNS domain')).click();
    cy.get('.ant-modal:visible').within(() => {
      cy.get('input#name').type(domain);
      cy.get('.ant-modal-footer button.ant-btn-primary').click();
    });

    cy.contains('tr', domain).within(() => {
      cy.contains(t('No target clusters selected'));
      cy.contains('a', domain).click();
    });
    cy.contains('button', t('Add DNS record')).click();
    cy.get('.ant-modal:visible').within(() => {
      cy.get('input#host').type('@');
      cy.get('input#addresses_0_ip').type('192.0.2.42');
      cy.get('.ant-modal-footer button.ant-btn-primary').click();
    });
    cy.contains('tr', '192.0.2.42').contains('button', t('Edit DNS record')).click();

    cy.intercept({ method: 'PUT', url: new RegExp(`/domains/${domain}/records/(%40|@)\\?`), times: 1 }, {
      statusCode: 409,
      body: { code: 409, message: 'Request conflict' },
    }).as('staleRecord');
    cy.get('.ant-modal:visible').within(() => {
      cy.get('input#addresses_0_ip').clear().type('192.0.2.43');
      cy.get('.ant-modal-footer button.ant-btn-primary').click();
    });
    cy.wait('@staleRecord');
    cy.get('.ant-modal:visible').within(() => {
      cy.get('input#addresses_0_ip').should('have.value', '192.0.2.43');
      cy.get('.ant-modal-footer button.ant-btn-primary').should('be.disabled');
      cy.contains('button', t('Reload latest DNS version')).click();
      cy.contains(t('Latest DNS version loaded. Review it before submitting your changes.'));
      cy.get('input#addresses_0_ip').should('have.value', '192.0.2.43');
      cy.get('.ant-modal-footer button.ant-btn-primary').click();
    });

    cy.contains('tr', '192.0.2.43').contains('button', t('Delete DNS record')).click();
    cy.get('.ant-modal:visible .ant-modal-footer button.ant-btn-primary').click();
    cy.contains('tr', '192.0.2.43').should('not.exist');
    cy.contains('.ant-card-head a', t('DNS Management')).click();
    cy.contains('tr', domain).contains('button', t('Delete DNS domain')).click();
    cy.get('.ant-modal:visible .ant-modal-footer button.ant-btn-primary').click();
    cy.contains('tr', domain).should('not.exist');
  });

  enabledCase('offers eligible targets and displays the per-target receipt', () => {
    const domain = 'target-status-fixture.test';
    const detail = {
      metadata: { name: domain, uid: 'domain-fixture', resourceVersion: '42' },
      spec: {},
      status: { count: 0, syncTargets: [] },
    };
    cy.intercept('GET', `**/domains/${domain}`, (req) => req.reply(detail));
    cy.intercept('GET', '**/api/core.kubeclipper.io/v1/clusters?*', {
      items: [
        { metadata: { name: 'ready-cluster', uid: 'ready-uid' }, masters: [{}], status: { phase: 'Running' } },
        { metadata: { name: 'installing-cluster', uid: 'installing-uid' }, masters: [{}], status: { phase: 'Installing' } },
      ],
    });
    cy.intercept('PUT', `**/domains/${domain}?resourceVersion=42`, (req) => {
      expect(req.body.clusterUIDs).to.deep.equal(['ready-uid']);
      detail.metadata.resourceVersion = '43';
      detail.spec.clusterUIDs = ['ready-uid'];
      detail.status.syncTargets = [{
        clusterUID: 'ready-uid',
        clusterName: 'ready-cluster',
        phase: 'Applied',
        desiredRevision: 1,
        appliedRevision: 1,
        lastAttemptAt: '2026-11-20T12:00:00Z',
      }];
      req.reply(detail);
    }).as('selectTarget');
    cy.login(`${path}/${domain}`);
    cy.contains('button', t('DNS sync settings')).click();
    cy.get('.ant-modal:visible .ant-select-selector').click();
    cy.get('.ant-select-dropdown:visible').contains('ready-cluster').click();
    cy.contains('.ant-select-dropdown:visible', 'installing-cluster').should('not.exist');
    cy.get('.ant-modal:visible .ant-modal-footer button.ant-btn-primary').click();
    cy.wait('@selectTarget');
    cy.contains(t('DNS ConfigMap updated')).should('be.visible');
  });

  enabledCase('reloads concurrent target changes without losing a description draft', () => {
    const domain = 'concurrent-target-fixture.test';
    const detail = { metadata: { name: domain, uid: 'stable-uid', resourceVersion: '42' },
      spec: { description: 'Before', clusterUIDs: [] }, status: { count: 0 } };
    cy.intercept('GET', `**/domains/${domain}`, (req) => req.reply(detail));
    cy.intercept('GET', '**/api/core.kubeclipper.io/v1/clusters?*', { items: [] });
    cy.intercept('PUT', `**/domains/${domain}?resourceVersion=42`, (req) => {
      detail.metadata.resourceVersion = '43';
      detail.spec.clusterUIDs = ['new-cluster'];
      detail.status.syncTargets = [{ clusterUID: 'new-cluster', clusterName: 'New cluster', phase: 'Pending' }];
      req.reply(409, { code: 409, message: 'Request conflict' });
    });
    cy.intercept('PUT', `**/domains/${domain}?resourceVersion=43`, (req) => {
      expect(req.body).to.deep.equal({ description: 'My description', clusterUIDs: ['new-cluster'] });
      req.reply(detail);
    }).as('saveFresh');
    cy.login(`${path}/${domain}`);
    cy.contains('button', t('DNS sync settings')).click();
    cy.get('.ant-modal:visible').within(() => {
      cy.get('textarea#description').clear().type('My description');
      cy.get('.ant-modal-footer button.ant-btn-primary').click();
      cy.contains('button', t('Reload latest DNS version')).click();
      cy.get('textarea#description').should('have.value', 'My description');
      cy.contains('.ant-select-selection-item', 'New cluster');
      cy.get('.ant-modal-footer button.ant-btn-primary').click();
    });
    cy.wait('@saveFresh');
  });

  enabledCase('shows restricted scope even when every target is hidden', () => {
    const domain = 'restricted-target-fixture.test';
    cy.intercept('GET', `**/domains/${domain}`, {
      metadata: { name: domain, uid: 'restricted-uid', resourceVersion: '42' },
      spec: {}, status: { targetsRestricted: true },
    });
    cy.login(`${path}/${domain}`);
    cy.contains(t('DNS target visibility is restricted')).should('be.visible');
    cy.contains(t('No target clusters selected')).should('not.exist');
    cy.contains('button', t('DNS sync settings')).should('not.exist');
    cy.contains('button', t('Add DNS record')).should('not.exist');
  });

  ['view', 'create', 'edit', 'delete'].forEach((action) => {
    enabledCase(`uses the DNS ${action} permission for its corresponding controls`, () => {
      const domain = 'dns-role-fixture.test';
      const permitted = action === 'view' ? ['view'] : ['view', action];
      cy.intercept('GET', '**/api/iam.kubeclipper.io/v1/users/*/roles', [
        ...permitted.map((verb) => ({ metadata: { annotations: {
          'kubeclipper.io/role-template-rules': JSON.stringify({ dns: verb }),
        } } })),
        { metadata: { annotations: { 'kubeclipper.io/role-template-rules': '{"clusters":"view"}' } } },
      ]);
      cy.intercept('GET', `**/domains/${domain}`, {
        metadata: { name: domain, uid: 'role-uid', resourceVersion: '42' },
        spec: { records: { api: { rr: 'api', parseRecord: [{ type: 'A', ip: '192.0.2.42' }] } } },
        status: { count: 1 },
      });
      cy.login(`${path}/${domain}`);
      cy.contains('a', t('DNS Management')).should('exist');
      cy.contains('button', t('Add DNS record')).should(action === 'create' ? 'exist' : 'not.exist');
      cy.contains('button', t('DNS sync settings')).should(action === 'edit' ? 'exist' : 'not.exist');
      cy.contains('button', t('Delete DNS record')).should(action === 'delete' ? 'exist' : 'not.exist');
    });
  });

  it('hides the navigation and blocks direct access when DNS is disabled', () => {
    cy.intercept('GET', '**/api/config.kubeclipper.io/v1/configz', { dnsManagement: false });
    cy.login(path, false);
    cy.get('a[href="/cluster/dns"]').should('not.exist');
    cy.contains('button', t('Create DNS domain')).should('not.exist');
  });
});
