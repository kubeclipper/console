const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const dns = require('./dns');
const exerciseBackupSpace = require('./backup-space');

const dist = path.resolve(
  process.env.CONSOLE_SMOKE_DIST || path.join(__dirname, '../../dist')
);
const dnsOnly = process.argv.includes('--dns-only');
const workloadExpected = !process.argv.includes('--without-workload');
const core = '/apis/api/core.kubeclipper.io/v1';
const config = '/apis/api/config.kubeclipper.io/v1';
const iam = '/apis/api/iam.kubeclipper.io/v1';
const clusterName = 'smoke-cluster';
const nodeName = 'smoke-node';
const workloadNodes = `/apis/cluster/${clusterName}/api/v1/nodes`;
const planDigest = 'a'.repeat(64);
const warningDigest = 'b'.repeat(64);
const list = (items) => ({ items, totalCount: items.length });
const mediaTypes = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

function serveDist(req, res) {
  const { pathname } = new URL(req.url, 'http://localhost');
  const target = path.resolve(
    dist,
    pathname.includes('.') && !pathname.startsWith('/cluster/dns/')
      ? `.${pathname}`
      : 'index.html'
  );
  if (!target.startsWith(`${dist}${path.sep}`)) {
    res.writeHead(404).end();
    return;
  }
  fs.readFile(target).then(
    (data) =>
      res
        .writeHead(200, {
          'Content-Type':
            mediaTypes[path.extname(target)] || 'application/octet-stream',
        })
        .end(data),
    () => res.writeHead(404).end()
  );
}

function credentials(label) {
  const encoded = Buffer.from(
    JSON.stringify({ username: 'smoke', label })
  ).toString('base64url');
  return {
    access_token: `eyJhbGciOiJub25lIn0.${encoded}.`,
    refresh_token: `fixture-${label}`,
    expires_in: 3600,
    refresh_expires_in: 7200,
  };
}

const login = credentials('login');
const refreshed = credentials('refresh');
const cluster = {
  metadata: { name: clusterName, uid: 'fixture-cluster', labels: {} },
  status: { phase: 'Running' },
  masters: [{ id: nodeName }],
  workers: [],
  version: 'v1.38.0',
  networking: {
    pods: { cidrBlocks: ['10.244.0.0/16'] },
    services: { cidrBlocks: ['10.96.0.0/12'] },
  },
};
const node = {
  metadata: {
    name: nodeName,
    labels: {
      'kubeclipper.io/arch': 'amd64',
      'topology.kubeclipper.io/region': 'default',
    },
  },
  status: {
    conditions: [{ type: 'Ready', status: 'True' }],
    nodeInfo: { arch: 'amd64', hostname: nodeName },
    ipv4DefaultIP: '192.0.2.10',
    capacity: { cpu: '4', memory: '8Gi' },
  },
};

async function exercise(browser, origin, dnsFixture) {
  const context = await browser.newContext();
  context.setDefaultTimeout(15000);
  await context.addCookies([{ name: 'lang', value: 'en', url: origin }]);
  let refreshCount = 0;
  let preflightCount = 0;
  const sessionHeaders = [];
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const endpoint = url.pathname;
    if (!endpoint.startsWith('/apis/')) return route.continue();
    const reply = (json) => route.fulfill({ json });
    if (dnsFixture) {
      const response = dnsFixture(request, url);
      if (response) return route.fulfill(response);
    }
    if (endpoint === '/apis/oauth/login') return reply(login);
    if (endpoint === '/apis/oauth/token') {
      refreshCount++;
      return reply(refreshed);
    }
    if (endpoint === '/apis/session-smoke') {
      sessionHeaders.push(request.headers().authorization);
      return reply({ ok: true });
    }
    if (endpoint === `${iam}/users/smoke`) {
      return reply({ metadata: { name: 'smoke' } });
    }
    if (endpoint === `${iam}/users/smoke/roles`) {
      return reply([
        {
          metadata: {
            annotations: {
              'kubeclipper.io/role-template-rules': JSON.stringify({
                clusters: ['access', 'edit', 'create'],
                ...(dnsFixture && { dns: dnsFixture.permissions }),
              }),
            },
          },
        },
      ]);
    }
    if (endpoint === `${core}/clusters`) {
      if (request.method() !== 'POST') return reply(list([cluster]));
      assert.equal(url.searchParams.get('dryRun'), 'true');
      preflightCount++;
      return reply({
        preflight: {
          status: 'passed',
          nodes: [
            {
              id: nodeName,
              ip: '192.0.2.10',
              role: 'control-plane',
              status: 'passed',
              checks: [{ name: 'cpu', status: 'passed', actual: '4' }],
            },
          ],
        },
        confirmation: { schemaVersion: 'v1', planDigest, warningDigest },
        status: { packagePlan: { components: [] } },
      });
    }
    if (endpoint === workloadNodes) {
      const capacity = {
        cpu: '4',
        memory: '8Gi',
        pods: '110',
        'ephemeral-storage': '10Gi',
      };
      return reply({
        apiVersion: 'v1',
        kind: 'NodeList',
        items: [
          {
            apiVersion: 'v1',
            kind: 'Node',
            metadata: { name: 'workload-fixture-node', labels: {} },
            spec: {},
            status: {
              capacity,
              allocatable: capacity,
              conditions: [{ type: 'Ready', status: 'True' }],
              nodeInfo: { architecture: 'amd64', kubeletVersion: 'v1.38.0' },
            },
          },
        ],
      });
    }
    if (endpoint === `${core}/clusters/${clusterName}`) return reply(cluster);
    if (endpoint === `${core}/nodes`) return reply(list([node]));
    if (endpoint === `${core}/regions`)
      return reply(list([{ metadata: { name: 'default' } }]));
    if (endpoint === `${core}/registries`) {
      return reply(
        list([
          {
            metadata: { name: 'fixture-registry' },
            scheme: 'https',
            host: 'registry.example.invalid',
          },
        ])
      );
    }
    if (endpoint === `${config}/components`) return reply([]);
    if (endpoint === `${config}/componentmeta`) {
      return reply({
        defaultImageRegistry: 'fixture-registry',
        rules: [
          {
            version: 'v1.38.0',
            arch: 'amd64',
            version_control: {
              cri: [{ name: 'containerd', version: '2.3.8', default: true }],
              cni: [{ name: 'calico', version: 'v3.33.1', default: true }],
            },
          },
        ],
      });
    }
    return reply(list([]));
  });

  const page = await context.newPage();
  if (dnsFixture) {
    await dns.exercise(context, page, origin, dnsFixture);
    await context.close();
    return;
  }
  await page.goto(`${origin}/auth/login`);
  await page.locator('#normal_login_username').fill('smoke');
  await page.locator('#normal_login_password').fill('fixture-password');
  await page.locator('form button[type=submit]').click();
  await page.waitForURL('**/cluster');
  await page.getByText(clusterName, { exact: true }).first().waitFor();
  process.stdout.write('Login and cluster list loaded\n');

  await page.evaluate(async () => {
    const stored = JSON.parse(localStorage.getItem('token'));
    stored.value.expires = Date.now() - 1000;
    localStorage.setItem('token', JSON.stringify(stored));
    await Promise.all([
      window.request.get('/session-smoke'),
      window.request.get('/session-smoke'),
    ]);
  });
  assert.equal(refreshCount, 1);
  assert.deepEqual(
    sessionHeaders,
    Array(2).fill(`Bearer ${refreshed.access_token}`)
  );
  process.stdout.write('Concurrent requests used the refreshed session\n');

  await page.goto(`${origin}/cluster/create`);
  await page.locator('#form-item-col-name input').fill('smoke-preview');
  await page.locator(`#form-item-col-nodes input[value="${nodeName}"]`).check();
  await page
    .locator('.multi-transfer-right .right-item .btn-to-right')
    .first()
    .click();
  await page.locator('[data-action=step-next]').click();
  await page.locator('[data-action=step-quick]').click();
  await page.locator('[data-action=step-confirm]:enabled').waitFor();
  assert.ok(preflightCount > 0);
  process.stdout.write('Cluster wizard accepted the preflight\n');

  await exerciseBackupSpace(page, {
    origin,
    core,
    nodeName,
    confirmation: { schemaVersion: 'v1', planDigest, warningDigest },
  });

  await page.goto(`${origin}/cluster`);
  await page.getByText(clusterName, { exact: true }).first().waitFor();
  await page
    .locator('tr')
    .filter({ hasText: clusterName })
    .getByRole('button', { name: 'More' })
    .click();
  const workloadAction = page.getByText(/^workload$/i).last();
  if (!workloadExpected) {
    assert.equal(await workloadAction.count(), 0);
    await page.goto(`${origin}/kube/node/nodes`);
    assert.equal(await page.locator('#sub-app').count(), 0);
    process.stdout.write(
      'Disabled build has no Workload action or subapplication\n'
    );
    return;
  }

  await Promise.all([
    context.waitForEvent('response', {
      predicate: (response) =>
        new URL(response.url()).pathname === '/kube/index.html' &&
        response.ok(),
    }),
    context.waitForEvent('response', {
      predicate: (response) =>
        new URL(response.url()).pathname === workloadNodes && response.ok(),
    }),
    workloadAction.click(),
  ]);
  const workloadPage =
    context
      .pages()
      .find((tab) => new URL(tab.url()).pathname.startsWith('/kube/')) || page;
  await workloadPage
    .locator('#sub-app')
    .getByText('workload-fixture-node', { exact: true })
    .waitFor();
  process.stdout.write('Workload microfrontend displayed cluster data\n');
}

async function main() {
  const version = JSON.parse(
    await fs.readFile(path.join(dist, 'version.json'), 'utf8')
  );
  assert.equal(version.add_workload, String(workloadExpected));
  if (process.env.CONSOLE_SMOKE_SHA)
    assert.equal(version.commit_ref, process.env.CONSOLE_SMOKE_SHA);
  if (!workloadExpected) {
    await assert.rejects(fs.access(path.join(dist, 'kube/index.html')), {
      code: 'ENOENT',
    });
  }
  const server = http.createServer(serveDist);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: process.env.CONSOLE_SMOKE_CHROMIUM,
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    if (!dnsOnly) await exercise(browser, origin);
    await exercise(browser, origin, dns.fixture(core, config));
  } finally {
    await browser?.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
