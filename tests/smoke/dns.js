const assert = require('node:assert/strict');
const path = require('node:path');

const originalName = 'occupied.test';
const draftName = 'renamed.test';
const description = 'Keep this description';
const createdAt = '2026-11-20T12:00:00Z';
const addresses = (ip) => [{ type: 'A', ip }];
const record = (rr, ip) => ({
  rr,
  createTime: createdAt,
  parseRecord: addresses(ip),
});
const domain = (name, uid) => ({
  metadata: { name, uid, resourceVersion: '1' },
  spec: { description: '', records: { api: record('api', '192.0.2.10') } },
  status: { count: 1 },
});

function fixture(core, config) {
  const domains = new Map([
    [originalName, domain(originalName, 'original')],
    [
      'restricted.test',
      {
        ...domain('restricted.test', 'restricted'),
        status: { targetsRestricted: true },
      },
    ],
  ]);
  const writes = [];
  let deleteConflict = true;
  let domainDeleteConflict = true;
  let editConflict = true;
  const version = (target) => target.metadata.resourceVersion;
  const advance = (target) => {
    target.metadata.resourceVersion = String(Number(version(target)) + 1);
  };
  const reply = (json, status = 200) => ({ json, status });
  const conflict = (reason) =>
    reply({ code: 409, message: 'Request conflict', reason }, 409);
  const changed = (name, reason = 'domain changed or is being deleted') =>
    conflict(
      `Operation cannot be fulfilled on domains.core.kubeclipper.io "${name}": ${reason}`
    );

  function handle(request, url) {
    const method = request.method();
    if (url.pathname === `${config}/configz`)
      return reply({ dnsManagement: handle.enabled });
    const root = `${core}/domains`;
    if (url.pathname !== root && !url.pathname.startsWith(`${root}/`))
      return undefined;
    handle.reads += Number(method === 'GET');
    const [name, , host] = url.pathname
      .slice(root.length + 1)
      .split('/')
      .map(decodeURIComponent);
    const target = domains.get(name);
    const requestedVersion = url.searchParams.get('resourceVersion');
    if (method === 'GET')
      return reply(name ? target : { items: [...domains.values()] });

    const body = request.postDataJSON();
    writes.push({ method, name, host, version: requestedVersion, body });
    if (!name && method === 'POST') {
      const canonical = body.name.toLowerCase().replace(/\.$/, '');
      if (domains.has(canonical)) {
        return conflict(
          `domains.core.kubeclipper.io "${canonical}" already exists`
        );
      }
      const created = domain(canonical, 'created');
      created.spec = { description: body.description, records: {} };
      domains.set(canonical, created);
      return reply(created, 201);
    }

    if (!target) return reply({ code: 404, message: 'Object not found' }, 404);
    if (target.spec.deleteRequested || requestedVersion !== version(target))
      return changed(name);
    if (!host && method === 'DELETE') {
      if (domainDeleteConflict) {
        domainDeleteConflict = false;
        domains.set(name, {
          ...target,
          metadata: { ...target.metadata, uid: 'replacement' },
        });
        const replacement = domains.get(name);
        replacement.spec = {
          ...target.spec,
          description: 'Replacement DNS domain',
          records: { api: record('api', '192.0.2.88') },
        };
        replacement.status = { count: 1 };
        advance(replacement);
        return changed(name);
      }
      target.spec.deleteRequested = true;
      delete target.spec.clusterUIDs;
      advance(target);
      return { status: 202 };
    }

    const records = target.spec.records;
    if (method === 'POST') {
      if (handle.failNextAdd) {
        handle.failNextAdd = false;
        advance(target);
        return changed(name);
      }
      const canonical = body.host.toLowerCase();
      if (records[canonical])
        return changed(name, `record "${canonical}" already exists`);
      advance(target);
      records[canonical] = {
        rr: canonical,
        createTime: createdAt,
        parseRecord: body.addresses,
      };
      return reply(records[canonical], 201);
    }
    if (method === 'PUT' && editConflict) {
      editConflict = false;
      // An independent AAAA change must be merged with the user's A draft.
      records[host].parseRecord.push({ type: 'AAAA', ip: '2001:db8::1' });
      advance(target);
      return changed(name);
    }
    if (method === 'PUT' && handle.replaceOnEdit) {
      handle.replaceOnEdit = false;
      target.metadata.uid = 'edited-domain-replacement';
      advance(target);
      return changed(name);
    }
    if (method === 'PUT') {
      advance(target);
      records[host].parseRecord = body.addresses;
      return reply(records[host]);
    }
    if (method === 'DELETE') {
      if (deleteConflict) {
        deleteConflict = false;
        // The replacement can share the same timestamp down to the wire's seconds.
        records[host] = record(host, '192.0.2.99');
        advance(target);
        return changed(name);
      }
      delete records[host];
      advance(target);
      return { status: 204 };
    }
    throw new Error(`Unexpected DNS fixture write ${method} ${url.pathname}`);
  }
  Object.assign(handle, {
    enabled: true,
    permissions: ['manage'],
    reads: 0,
    writes,
    finishDelete(name) {
      assert.equal(domains.get(name).spec.deleteRequested, true);
      domains.delete(name);
    },
  });
  return handle;
}

async function login(page, origin) {
  await page.goto(`${origin}/auth/login`);
  await page.locator('#normal_login_username').fill('smoke');
  await page.locator('#normal_login_password').fill('fixture-password');
  await page.locator('form button[type=submit]').click();
  await page.waitForURL('**/cluster');
}

async function exercise(context, page, origin, fixtureState) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const modal = page.locator('.ant-modal:visible');
  const submit = modal.locator('.ant-modal-footer button.ant-btn-primary');
  const reload = modal.getByRole('button', {
    name: 'Reload latest DNS version',
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const row = (text) => page.getByRole('row').filter({ hasText: text });
  const notice = page.getByText(
    'DNS data changed. Review the latest version before deleting.'
  );
  const evidence = process.env.CONSOLE_SMOKE_EVIDENCE;
  const shot = async (name) =>
    evidence &&
    page.screenshot({
      path: path.join(evidence, `${name}.png`),
      animations: 'disabled',
    });
  const response = (method, status) =>
    page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname.includes('/domains') &&
        res.request().method() === method &&
        res.status() === status
    );
  const write = async (method, status) => {
    await Promise.all([response(method, status), submit.click()]);
  };
  const domainPostCount = () =>
    fixtureState.writes.filter(({ name }) => !name).length;

  await login(page, origin);
  await page.goto(`${origin}/cluster/dns`);
  await page.getByRole('link', { name: originalName }).waitFor();
  await button('Create DNS domain').click();
  await modal.locator('#name').fill('Occupied.TEST.');
  await modal.locator('#description').fill(description);
  await write('POST', 409);
  await modal
    .getByRole('alert')
    .or(modal.locator('.ant-form-item-explain-error'))
    .first()
    .waitFor();
  await shot('dns-domain-conflict');
  assert.equal(
    await reload.count(),
    0,
    'duplicate domain must not offer a version reload'
  );
  await modal
    .getByText('This DNS domain already exists.', { exact: true })
    .waitFor();
  assert.equal(await submit.isEnabled(), true);
  assert.equal(await modal.locator('#description').inputValue(), description);
  await submit.click();
  await modal.locator('.ant-form-item-explain-error').waitFor();
  assert.equal(domainPostCount(), 1);
  await modal.locator('#name').fill(draftName);
  await write('POST', 201);
  await row(draftName).getByText(description).waitFor();
  assert.deepEqual(fixtureState.writes.at(-1).body, {
    name: draftName,
    description,
  });
  await shot('dns-domain-renamed');

  await page.getByRole('link', { name: originalName }).click();
  const ip = modal.locator('#addresses_0_ip');
  await button('Add DNS record').click();
  await modal.locator('#host').fill('api');
  await ip.fill('192.0.2.20');
  await write('POST', 409);
  await modal
    .getByText('This DNS record already exists.', { exact: true })
    .waitFor();
  await shot('dns-record-conflict');
  assert.equal(await reload.count(), 0);
  assert.equal(await ip.inputValue(), '192.0.2.20');
  const recordWriteCount = fixtureState.writes.length;
  await submit.click();
  await modal.locator('.ant-form-item-explain-error').waitFor();
  assert.equal(fixtureState.writes.length, recordWriteCount);
  await modal.locator('#host').fill('@');
  await write('POST', 201);
  await row('192.0.2.20').getByText(originalName, { exact: true }).waitFor();

  // A create-record POST can also conflict on the parent version.
  await button('Add DNS record').click();
  await modal.locator('#host').fill('fresh');
  await ip.fill('192.0.2.21');
  fixtureState.failNextAdd = true;
  await write('POST', 409);
  await reload.waitFor();
  assert.equal(await submit.isDisabled(), true);
  await reload.click();
  await modal
    .getByText(
      'Latest DNS version loaded. Review it before submitting your changes.'
    )
    .waitFor();
  assert.equal(await ip.inputValue(), '192.0.2.21');
  await write('POST', 201);
  await row('192.0.2.21').waitFor();

  await row('192.0.2.10')
    .getByRole('button', { name: 'Edit DNS record' })
    .click();
  await ip.fill('192.0.2.31');
  await write('PUT', 409);
  await reload.waitFor();
  assert.equal(await ip.inputValue(), '192.0.2.31');
  assert.equal(await submit.isDisabled(), true);
  await reload.click();
  await modal
    .getByText(
      'Latest DNS version loaded. Review it before submitting your changes.'
    )
    .waitFor();
  await write('PUT', 200);
  await row('192.0.2.31')
    .getByText(/2001:db8::1/)
    .waitFor();
  assert.deepEqual(fixtureState.writes.at(-1).body.addresses, [
    ...addresses('192.0.2.31'),
    { type: 'AAAA', ip: '2001:db8::1' },
  ]);

  await row('192.0.2.31')
    .getByRole('button', { name: 'Delete DNS record' })
    .click();
  const beforeDelete = fixtureState.writes.length;
  await write('DELETE', 409);
  await notice.waitFor();
  await modal.waitFor({ state: 'hidden' });
  await row('192.0.2.99').waitFor();
  await shot('dns-delete-refreshed');
  assert.equal(fixtureState.writes.length, beforeDelete + 1);
  await row('192.0.2.99')
    .getByRole('button', { name: 'Delete DNS record' })
    .click();
  await write('DELETE', 204);
  await row('192.0.2.99').waitFor({ state: 'hidden' });

  await row('192.0.2.20')
    .getByRole('button', { name: 'Edit DNS record' })
    .click();
  await ip.fill('192.0.2.22');
  const beforeReplacement = fixtureState.writes.length;
  fixtureState.replaceOnEdit = true;
  await write('PUT', 409);
  await reload.waitFor();
  assert.equal(await submit.isDisabled(), true);
  await reload.click();
  await modal.waitFor({ state: 'hidden' });
  await page
    .getByText(
      'The original DNS object is no longer editable. Open it again to continue.'
    )
    .waitFor();
  await row('192.0.2.20').waitFor();
  assert.equal(await row('192.0.2.22').count(), 0);
  assert.equal(fixtureState.writes.length, beforeReplacement + 1);

  await page.goto(`${origin}/cluster/dns`);
  await row(draftName)
    .getByRole('button', { name: 'Delete DNS domain' })
    .click();
  await write('DELETE', 409);
  await notice.waitFor();
  await modal.waitFor({ state: 'hidden' });
  await row(draftName).getByText('Replacement DNS domain').waitFor();
  await row(draftName)
    .getByRole('button', { name: 'Delete DNS domain' })
    .click();
  await write('DELETE', 202);
  await modal.waitFor({ state: 'hidden' });
  await row(draftName).getByText('DNS domain is being deleted').waitFor();
  assert.equal(
    await row(draftName)
      .getByRole('button', { name: 'Delete DNS domain' })
      .count(),
    0
  );
  const writesBeforeCleanup = fixtureState.writes.length;
  await row(draftName).getByRole('link', { name: draftName }).click();
  await page.getByText('DNS domain is being deleted').waitFor();
  await row('192.0.2.88').waitFor();
  for (const action of [
    'DNS sync settings',
    'Add DNS record',
    'Edit DNS record',
    'Delete DNS record',
  ]) {
    assert.equal(await button(action).count(), 0);
  }
  await shot('dns-domain-deleting');
  assert.equal(fixtureState.writes.length, writesBeforeCleanup);
  fixtureState.finishDelete(draftName);
  await page
    .locator('.ant-card-head')
    .getByRole('link', { name: 'DNS Management' })
    .click();
  await row(originalName).waitFor();
  await row(draftName).waitFor({ state: 'hidden' });

  await page.goto(`${origin}/cluster/dns/restricted.test`);
  await page.getByText('DNS target visibility is restricted').waitFor();
  assert.equal(await button('Add DNS record').count(), 0);
  assert.equal(await button('Edit DNS record').count(), 0);
  assert.equal(await button('Delete DNS record').count(), 0);

  const newLogin = async () => {
    await context.clearCookies();
    await context.addCookies([{ name: 'lang', value: 'en', url: origin }]);
    await page.evaluate(() => localStorage.clear());
    await login(page, origin);
  };
  fixtureState.permissions = ['view'];
  await newLogin();
  await page.goto(`${origin}/cluster/dns/${originalName}`);
  await row('192.0.2.20').waitFor();
  assert.equal(await button('Add DNS record').count(), 0);
  assert.equal(await button('DNS sync settings').count(), 0);
  assert.equal(await button('Delete DNS record').count(), 0);

  fixtureState.enabled = false;
  await newLogin();
  const reads = fixtureState.reads;
  await Promise.all([
    page.waitForResponse((res) => res.url().endsWith('/configz') && res.ok()),
    page.goto(`${origin}/cluster/dns`),
  ]);
  await page.locator('.ant-menu-root').first().waitFor({ state: 'attached' });
  assert.equal(await page.locator('a[href="/cluster/dns"]').count(), 0);
  assert.equal(await button('Create DNS domain').count(), 0);
  assert.equal(fixtureState.reads, reads);
  assert.deepEqual(errors, []);
  console.log(
    'DNS duplicate names, stale create/edit/delete, permissions and disabled route passed'
  );
}

module.exports = { fixture, exercise };
