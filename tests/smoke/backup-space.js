const assert = require('node:assert/strict');

const unverified =
  'The selected backup space must be verified before continuing.';
const missing =
  'The selected backup space no longer exists. Select another backup space.';
const deleted = 'The selected backup space was deleted before submission.';

async function exerciseBackupSpace(
  page,
  { origin, core, nodeName, confirmation }
) {
  const field = page.locator('#form-item-col-backupPoint');
  const errorsInField = field.locator('.ant-form-item-explain-error');
  const failed = field.getByText('Unable to load backup spaces.');
  const retry = field.getByText('Retry', { exact: true });
  const enabled = field.locator('.ant-select:not(.ant-select-disabled)');
  const next = page.locator('[data-action=step-next]');
  const quick = page.locator('[data-action=step-quick]');
  const confirm = page.locator('[data-action=step-confirm]');
  const readyToConfirm = page.locator('[data-action=step-confirm]:enabled');
  const errors = [];
  const recordError = (error) => errors.push(error.message);
  const readPath = (url) => url.pathname === `${core}/backuppoints`;
  const createPath = (url) => url.pathname === `${core}/clusters`;
  let scenariosRead;
  let writes;
  let rejection;
  const read = async (route) => {
    assert.ok(scenariosRead.length > 0, 'unexpected backup space read');
    const result = scenariosRead.shift();
    if (result === 'disconnect') return route.abort('connectionreset');
    if (result === 'unavailable') {
      return route.fulfill({
        status: 503,
        json: { code: 503, message: 'Backup spaces unavailable' },
      });
    }
    return route.fulfill({
      json: {
        items: result.map((name) => ({
          metadata: { name, uid: name },
          storageType: 'fs',
          fsConfig: { path: '/fixture' },
        })),
      },
    });
  };
  const create = async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.fallback();
    const dryRun = new URL(request.url()).searchParams.get('dryRun') === 'true';
    const { labels } = request.postDataJSON().metadata;
    writes.push({
      dryRun,
      space: labels['kubeclipper.io/backupPoint'],
      confirmation: request.headers()['x-kc-preflight-confirmation'],
    });
    if (rejection === (dryRun ? 'preview' : 'submit')) {
      return route.fulfill({
        status: 400,
        json: { code: 400, reason: deleted, message: 'Bad request' },
      });
    }
    if (!dryRun) return route.fulfill({ status: 200, json: {} });
    return route.fulfill({
      json: {
        preflight: {
          status: 'passed',
          nodes: [{ id: nodeName, status: 'passed', checks: [] }],
        },
        confirmation,
      },
    });
  };
  const choose = async (space) => {
    await enabled.locator('.ant-select-selector').click();
    await page
      .locator('.ant-select-dropdown:visible .ant-select-item-option')
      .getByText(space, { exact: true })
      .click();
  };

  page.on('pageerror', recordError);
  await page.route(readPath, read);
  await page.route(createPath, create);
  try {
    for (const scenario of [
      { name: 'backup-next', options: ['blue'] },
      {
        name: 'backup-quick',
        options: ['blue'],
        useQuick: true,
        disconnect: true,
      },
      { name: 'backup-removed', options: ['green'], rejection: 'submit' },
      {
        name: 'backup-unvalidated',
        options: ['green'],
        untouched: true,
        rejection: 'preview',
      },
    ]) {
      scenariosRead = [['blue', 'orange'], 'unavailable'];
      if (scenario.disconnect) scenariosRead.push('disconnect');
      scenariosRead.push(scenario.options);
      writes = [];
      rejection = scenario.rejection;

      await page.goto(`${origin}/cluster/create`);
      await page.locator('#form-item-col-name input').fill(scenario.name);
      await page
        .locator(`#form-item-col-nodes input[value="${nodeName}"]`)
        .check();
      await page
        .locator('.multi-transfer-right .right-item .btn-to-right')
        .first()
        .click();
      await next.click();
      await choose('blue');
      await next.click();
      await page
        .getByRole('button', { name: /Previous: Cluster Config/ })
        .click();
      await failed.waitFor();

      if (!scenario.untouched) {
        await (scenario.useQuick ? quick : next).click();
        await errorsInField.getByText(unverified, { exact: true }).waitFor();
      }
      if (scenario.disconnect) {
        await Promise.all([
          page.waitForEvent('requestfailed', {
            predicate: (request) => readPath(new URL(request.url())),
          }),
          retry.click(),
        ]);
        await failed.waitFor();
        await errorsInField.getByText(unverified, { exact: true }).waitFor();
      }
      assert.equal(writes.length, 0);
      await retry.click();
      await enabled.waitFor();
      await errorsInField
        .getByText(unverified, { exact: true })
        .waitFor({ state: 'hidden' });

      if (scenario.options[0] === 'green') {
        if (scenario.untouched) {
          assert.equal(await errorsInField.count(), 0);
          await next.click();
        }
        await errorsInField.getByText(missing, { exact: true }).waitFor();
        assert.equal(
          await field.getByText(missing, { exact: true }).count(),
          1
        );
        assert.equal(writes.length, 0);
        await choose('green');
      }
      await field.locator(`[title="${scenario.options[0]}"]`).waitFor();
      await page
        .locator('.ant-form-item-explain-error')
        .first()
        .waitFor({ state: 'hidden' });

      if (scenario.useQuick) {
        await quick.click();
      } else {
        await next.click();
        await page
          .getByRole('button', { name: /Previous: Cluster Config/ })
          .waitFor();
        await next.click();
      }

      if (rejection === 'preview') {
        await page
          .locator('.cluster-preflight [role=alert]')
          .getByText(deleted)
          .waitFor();
        assert.equal(await confirm.isDisabled(), true);
        assert.ok(writes.length > 0 && writes.every((write) => write.dryRun));
      } else {
        await readyToConfirm.waitFor();
        assert.ok(writes.length > 0 && writes.every((write) => write.dryRun));
        await confirm.click();
        if (rejection === 'submit') {
          await page.getByText(deleted, { exact: true }).first().waitFor();
          assert.equal(new URL(page.url()).pathname, '/cluster/create');
        } else {
          await page.waitForURL('**/cluster');
        }
        assert.deepEqual(
          writes.filter((write) => !write.dryRun),
          [
            {
              dryRun: false,
              space: scenario.options[0],
              confirmation: `v1:${confirmation.planDigest}:${confirmation.warningDigest}`,
            },
          ]
        );
      }
      assert.ok(writes.every(({ space }) => space === scenario.options[0]));
      assert.deepEqual(scenariosRead, []);
      assert.deepEqual(errors, []);
      console.log(`${scenario.name} recovery, validation and payload passed`);
    }
  } finally {
    page.off('pageerror', recordError);
    await page.unroute(readPath, read);
    await page.unroute(createPath, create);
  }
}

module.exports = exerciseBackupSpace;
