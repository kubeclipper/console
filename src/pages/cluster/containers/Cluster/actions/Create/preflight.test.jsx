import React from 'react';
import { mount } from 'enzyme';
import { act } from 'react-dom/test-utils';
import Create from './index';

const mockClusterStore = {
  preflight: jest.fn(),
  createWithPreflight: jest.fn(),
};
const mockRouting = { push: jest.fn() };

jest.mock(
  'containers/Action',
  () => ({
    StepAction: class extends require('components/StepForm').default {
      get hasConfirmStep() {
        return true;
      }
    },
  }),
  { virtual: true }
);
jest.mock('mobx-react', () => ({ observer: (component) => component }));
jest.mock(
  'stores',
  () => ({
    rootStore: {
      hasPlugin: false,
      components: [],
      get clusterStore() {
        return mockClusterStore;
      },
      get routing() {
        return mockRouting;
      },
      templatesStore: { fetchListAll: async () => [] },
    },
  }),
  { virtual: true }
);
jest.mock('components/StepForm/steps', () => () => null);
jest.mock('components/Notify', () => ({
  error: jest.fn(),
  success: jest.fn(),
}));
jest.mock(
  './Node',
  () =>
    class extends require('react').Component {
      render() {
        return null;
      }
    }
);
jest.mock(
  './Confirm',
  () =>
    class extends require('react').Component {
      render() {
        return null;
      }
    }
);
jest.mock('./Cluster', () => () => null);
jest.mock('./Plugin', () => () => null);
jest.mock('./Storage', () => () => null);
jest.mock('resources/cluster', () => ({ computeAutoDetection: () => ({}) }), {
  virtual: true,
});
jest.mock(
  'resources/node',
  () => ({ formatNodesWithLabel: () => ({ master: [{ id: 'node-one' }] }) }),
  { virtual: true }
);
jest.mock(
  'utils',
  () => ({
    arrayInputValue: () => [],
    arrayInput2Label: () => ({}),
    encodeProperty: () => [],
    versionCompare: () => 0,
  }),
  { virtual: true }
);
jest.mock('antd', () => ({
  Alert: ({ message }) => <div role="alert">{message}</div>,
  Button: ({ loading, children, ...props }) => (
    <button type="button" {...props} disabled={loading || props.disabled}>
      {children}
    </button>
  ),
  Card: ({ title, children, extra }) => (
    <section>
      {title}
      {extra}
      {children}
    </section>
  ),
  Checkbox: ({ checked, onChange, children }) => (
    <label>
      <input type="checkbox" checked={checked} onChange={onChange} />
      {children}
    </label>
  ),
  Spin: ({ children }) => children,
  Tag: ({ children }) => <span>{children}</span>,
  Table: ({ columns, dataSource }) =>
    dataSource.map((node) => (
      <div key={node.id}>
        {columns.map((column) => (
          <div key={column.key}>{column.render(null, node)}</div>
        ))}
      </div>
    )),
}));

function report(status, name, reason) {
  return {
    status,
    nodes: [
      {
        id: 'node-one',
        ip: '192.0.2.10',
        role: 'control-plane',
        status,
        checks: [{ name, status, reason }],
      },
    ],
  };
}

const confirmation = {
  schemaVersion: 'v1',
  planDigest: 'a'.repeat(64),
  warningDigest: 'b'.repeat(64),
};

function preview(preflight) {
  return {
    confirmation,
    preflight,
    status: {
      packagePlan: {
        arch: 'amd64',
        components: [{ slot: 'cri', name: 'containerd', version: '2.2.4' }],
      },
    },
  };
}

it('requires preflight before confirmation and shows a new server-side rejection', async () => {
  global.t = (key) => key;
  let finishPreflight;
  mockClusterStore.preflight
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finishPreflight = resolve;
      })
    )
    .mockResolvedValueOnce(
      preview(report('unverified', 'agent', 'agent probe timed out'))
    )
    .mockResolvedValueOnce(preview(report('passed', 'cpu')));
  mockClusterStore.createWithPreflight.mockRejectedValueOnce({
    data: {
      preflight: report('failed', 'ports', 'TCP ports already in use: 6443'),
    },
  });
  let wizard;
  await act(async () => {
    wizard = mount(<Create location={{ search: '' }} />);
  });
  await act(async () => {
    wizard.instance().setState({
      current: wizard.instance().steps.length - 1,
      data: { name: 'demo', taints: [], externalIP: {}, IPVersion: 'IPv4' },
    });
  });
  const confirm = () => wizard.find('button[data-action="step-confirm"]');
  wizard.update();
  expect(confirm().prop('disabled')).toBe(true);
  expect(mockClusterStore.preflight).toHaveBeenCalledTimes(1);

  await act(async () =>
    finishPreflight(preview(report('warning', 'disk', 'low free space')))
  );
  wizard.update();
  expect(wizard.text()).toContain('192.0.2.10');
  expect(wizard.text()).toContain('containerd');
  expect(confirm().prop('disabled')).toBe(true);
  wizard
    .find('input[type="checkbox"]')
    .simulate('change', { target: { checked: true } });
  expect(confirm().prop('disabled')).toBe(false);

  await act(async () => confirm().simulate('click'));
  wizard.update();
  expect(mockClusterStore.createWithPreflight).toHaveBeenCalledWith(
    expect.any(Object),
    true,
    confirmation
  );
  expect(wizard.text()).toContain('TCP ports already in use: 6443');
  expect(confirm().prop('disabled')).toBe(true);
  expect(wizard.find('input[type="checkbox"]')).toHaveLength(0);

  const retry = async () => {
    await act(async () =>
      wizard.find('button[data-action="preflight-retry"]').simulate('click')
    );
    wizard.update();
  };
  await retry();
  expect(wizard.text()).toContain('agent probe timed out');
  expect(confirm().prop('disabled')).toBe(true);
  await retry();
  expect(confirm().prop('disabled')).toBe(false);
  wizard.unmount();
});

it('discards prior consent and submits only the replacement preview', async () => {
  global.t = (key) => key;
  const next = { ...confirmation, warningDigest: 'c'.repeat(64) };
  mockClusterStore.preflight.mockResolvedValueOnce(
    preview(report('warning', 'disk', 'disk warning'))
  );
  mockClusterStore.createWithPreflight.mockRejectedValueOnce({
    status: 409,
    data: {
      ...preview(report('warning', 'memory', 'memory warning')),
      confirmation: next,
    },
  });
  let wizard;
  await act(async () => {
    wizard = mount(<Create location={{ search: '' }} />);
  });
  await act(async () => {
    wizard.instance().setState({
      current: wizard.instance().steps.length - 1,
      data: { name: 'demo', taints: [], externalIP: {}, IPVersion: 'IPv4' },
    });
  });
  wizard.update();
  const confirm = () => wizard.find('button[data-action="step-confirm"]');
  const accept = () =>
    wizard
      .find('input[type="checkbox"]')
      .simulate('change', { target: { checked: true } });
  accept();
  await act(async () => confirm().simulate('click'));
  wizard.update();
  expect(wizard.text()).toContain('memory warning');
  expect(wizard.text()).not.toContain('disk warning');
  expect(confirm().prop('disabled')).toBe(true);
  expect(mockClusterStore.createWithPreflight).toHaveBeenCalledTimes(1);
  accept();
  await act(async () => confirm().simulate('click'));
  expect(mockClusterStore.createWithPreflight).toHaveBeenLastCalledWith(
    expect.any(Object),
    true,
    next
  );
  wizard.unmount();
});

it('blocks a passing preview from a server without confirmation support', async () => {
  global.t = (key) => key;
  mockClusterStore.preflight.mockResolvedValueOnce({
    preflight: report('passed', 'cpu'),
  });
  let wizard;
  await act(async () => {
    wizard = mount(<Create location={{ search: '' }} />);
  });
  await act(async () => {
    wizard.instance().setState({
      current: wizard.instance().steps.length - 1,
      data: { name: 'demo', taints: [], externalIP: {}, IPVersion: 'IPv4' },
    });
  });
  wizard.update();
  expect(
    wizard.find('button[data-action="step-confirm"]').prop('disabled')
  ).toBe(true);
  expect(wizard.text()).toContain(
    'The server did not provide a valid preflight confirmation. Check the server version.'
  );
  wizard.unmount();
});
