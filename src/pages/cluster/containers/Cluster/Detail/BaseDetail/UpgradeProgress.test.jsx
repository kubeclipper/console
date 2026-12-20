import React from 'react';
import { mount } from 'enzyme';
import UpgradeProgress from './UpgradeProgress';

beforeEach(() => {
  global.t = (key) => key;
  window.matchMedia = () => ({
    matches: false,
    addListener() {},
    removeListener() {},
  });
});

it('does not show upgrade state for a regular cluster', () => {
  expect(mount(<UpgradeProgress />).isEmptyRender()).toBe(true);
});

it('keeps observed node versions separate from the target during recovery', () => {
  const upgrade = {
    operationName: 'upgrade-123',
    stage: 'Recovery',
    sourceVersion: 'v1.36.4',
    targetVersion: 'v1.37.0',
    lastError: 'upgrade interrupted',
    nodes: [
      {
        uid: 'first',
        hostname: 'master-1',
        master: true,
        apiVersion: 'v1.37.0',
        kubeletVersion: 'v1.36.4',
        originallyUnschedulable: true,
      },
      {
        uid: 'second',
        hostname: 'worker-1',
        maintenanceOwner: 'upgrade-123',
        lastError: 'agent unavailable',
      },
    ],
  };
  const view = mount(<UpgradeProgress upgrade={upgrade} />);
  expect(view.text()).toContain('upgrade interrupted');
  const master = view.find('tr[data-row-key="first"]').text();
  expect(master).toContain('v1.37.0');
  expect(master).toContain('v1.36.4');
  expect(master).toContain('Previously cordoned');
  const worker = view.find('tr[data-row-key="second"]').text();
  expect(worker).toContain('Unknown');
  expect(worker).toContain('agent unavailable');
  expect(worker).toContain('Under maintenance');
  expect(worker).not.toContain('v1.37.0');
  view.unmount();
});
