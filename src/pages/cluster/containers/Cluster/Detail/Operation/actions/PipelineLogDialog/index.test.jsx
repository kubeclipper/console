/* Copyright 2026 KubeClipper Authors. Licensed under the Apache License, Version 2.0. */
import PipelineLog from './index';

const mockStore = { list: {}, reset: jest.fn() };
jest.mock(
  'containers/Action',
  () => ({
    ViewAction: class {
      setState(partial) {
        this.state = { ...this.state, ...partial };
      }
    },
  }),
  { virtual: true }
);
jest.mock(
  'stores',
  () => ({
    rootStore: {
      get operationStore() {
        return mockStore;
      },
    },
  }),
  { virtual: true }
);
jest.mock(
  'stores/websocket',
  () =>
    class {
      close = jest.fn();
    }
);
jest.mock('utils/localStorage', () => ({ getToken: () => '' }));
jest.mock('./LeftSteps', () => () => null);
jest.mock('./RightLogContent', () => () => null);
jest.mock('utils/object.mapper', () => ({
  operations: (op, tasks) => ({
    status: op.status.phase,
    operationSteps: [{ stepID: 'one', nodes: [], status: tasks }],
    uid: op.metadata.uid,
  }),
}));

const operation = (uid, phase = 'Failed') => ({
  metadata: { uid },
  status: { phase },
});
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
beforeEach(() => {
  delete mockStore.currentOperation;
  delete mockStore.currentNodesByStep;
});

it('does not let an older Task query overwrite a new operation snapshot', async () => {
  const dialog = new PipelineLog({});
  const old = deferred();
  dialog.fetchTasks = jest
    .fn()
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(['new task']);
  const pending = dialog.updateOperation(operation('old'));
  await dialog.updateOperation(operation('new', 'Succeeded'));
  old.resolve(['old error']);
  await pending;
  expect(mockStore.currentOperation.uid).toBe('new');
  expect(mockStore.currentNodesByStep.status).toEqual(['new task']);
});

it('rejects an older concurrent query even when both use the same operation object', async () => {
  const dialog = new PipelineLog({});
  const op = operation('same');
  const old = deferred();
  dialog.fetchTasks = jest
    .fn()
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(['retry task']);
  const pending = dialog.updateOperation(op);
  await dialog.updateOperation(op);
  old.resolve(['previous attempt']);
  await pending;
  expect(mockStore.currentNodesByStep.status).toEqual(['retry task']);
});

it('does not combine an old refresh with a newer Operation from the watch', async () => {
  const dialog = new PipelineLog({});
  await dialog.updateOperation(operation('old'), ['old task']);
  const old = deferred();
  dialog.fetchTasks = jest.fn().mockReturnValueOnce(old.promise);
  const pending = dialog.refreshTasks();
  await dialog.updateOperation(operation('new'), ['new task']);
  old.resolve(['late old task']);
  await pending;
  expect(mockStore.currentOperation.uid).toBe('new');
  expect(mockStore.currentNodesByStep.status).toEqual(['new task']);
});

it('ignores responses after unmount and preserves the current shared store', async () => {
  const dialog = new PipelineLog({});
  const old = deferred();
  dialog.fetchTasks = jest.fn().mockReturnValueOnce(old.promise);
  const pending = dialog.updateOperation(operation('old'));
  dialog.componentWillUnmount();
  mockStore.currentOperation = { uid: 'next-dialog' };
  old.resolve(['late']);
  await pending;
  expect(mockStore.currentOperation.uid).toBe('next-dialog');
  expect(mockStore.currentNodesByStep).toBeUndefined();
});

it('ignores an initial Operation read after a newer watch snapshot arrives', async () => {
  const dialog = new PipelineLog({});
  Object.defineProperty(dialog, 'item', { value: { name: 'operation' } });
  const old = deferred();
  global.request = { get: jest.fn().mockReturnValueOnce(old.promise) };
  const pending = dialog.loadOperation();
  await dialog.updateOperation(operation('current', 'Succeeded'), ['current']);
  old.resolve(operation('old'));
  await pending;
  expect(mockStore.currentOperation.uid).toBe('current');
  delete global.request;
});

it('shows the initial Operation error and retries from the alert', async () => {
  const dialog = new PipelineLog({});
  Object.defineProperty(dialog, 'item', { value: { name: 'operation' } });
  dialog.fetchTasks = jest.fn().mockResolvedValue(['recovered']);
  global.request = {
    get: jest
      .fn()
      .mockRejectedValueOnce({ reason: 'operation unavailable' })
      .mockResolvedValueOnce(operation('operation')),
  };

  await dialog.loadOperation();
  const alert = dialog.renderContent().props.children[0];
  expect(alert.props.description).toBe('operation unavailable');
  await alert.props.action.props.onClick();
  expect(dialog.state.operationError).toBe('');
  expect(mockStore.currentNodesByStep.status).toEqual(['recovered']);
  delete global.request;
});

it('retains the current task snapshot when a watch fetch fails', async () => {
  const dialog = new PipelineLog({});
  const current = operation('current');
  await dialog.updateOperation(current, ['last successful task']);
  dialog.fetchTasks = jest
    .fn()
    .mockRejectedValueOnce(new Error('task query unavailable'))
    .mockResolvedValueOnce(['new task']);

  await dialog.updateOperation(current);
  const alert = dialog.renderContent().props.children[1];
  expect(alert.props.description).toBe('task query unavailable');
  expect(mockStore.currentNodesByStep.status).toEqual(['last successful task']);
  await alert.props.action.props.onClick();
  expect(dialog.state.taskError).toBe('');
  expect(mockStore.currentNodesByStep.status).toEqual(['new task']);
});
