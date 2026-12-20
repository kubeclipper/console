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

import React from 'react';
import { Alert, Button } from 'antd';
import { reaction, toJS } from 'mobx';
import { ViewAction } from 'containers/Action';
import { rootStore } from 'stores';
import WebsocketStore from 'stores/websocket';
import { getToken } from 'utils/localStorage';
import { APIVERSION } from 'utils/constants';
import ObjectMapper from 'utils/object.mapper';

import RightLogContent from './RightLogContent';
import LeftSteps from './LeftSteps';
import styles from './index.less';

const readError = (error) => error?.reason || error?.message || t('Request failed');

export default class PipelineLog extends ViewAction {
  static id = 'viewlog';

  static title = t('ViewLog');

  static buttonText = t('ViewLog');

  static get modalSize() {
    return 'large';
  }

  static allowed() {
    return Promise.resolve(true);
  }

  constructor(props) {
    super(props);

    this.state = { ...this.state, operationError: '', taskError: '' };
    this.store = rootStore.operationStore;

    this.store.reset();
    this.websocket = new WebsocketStore();
    this.rawOperation = null;
    this.taskTimer = null;
    this.refreshing = false;
    this.disposer = null;
    this.manuallySelectedStepID = null;
    this.disposed = false;
    this.readVersion = 0;
  }

  componentDidMount() {
    this.store.list.silent = true;
    this.loadOperation();
    this.initWebsocket();
    this.taskTimer = setInterval(this.refreshTasks, 2000);
  }

  componentWillUnmount() {
    this.disposed = true;
    this.readVersion += 1;
    this.store.list.silent = false;
    this.websocket.close();
    this.disposer?.();
    if (this.taskTimer) {
      clearInterval(this.taskTimer);
      this.taskTimer = null;
    }
  }

  initWebsocket = () => {
    const token = getToken();
    this.websocket.watch(
      `api/operations.kubeclipper.io/v1alpha1/operations?fieldSelector=metadata.name=${encodeURIComponent(
        this.item.name
      )}&watch=true&token=${encodeURIComponent(token)}`
    );

    this.disposer = reaction(
      () => this.websocket.message,
      (message) => {
        message = toJS(message);
        const types = ['ADDED', 'MODIFIED', 'DELETED'];
        if (types.includes(message.type)) {
          this.updateOperation(message.object);
        }
      }
    );
  };

  loadOperation = async () => {
    const version = ++this.readVersion;
    try {
      const operation = await request.get(
        `${APIVERSION.operations}/operations/${encodeURIComponent(
          this.item.name
        )}`
      );
      if (this.disposed || version !== this.readVersion) return;
      await this.updateOperation(operation);
    } catch (error) {
      if (this.isCurrentRead(version)) {
        this.setState({ operationError: readError(error) });
      }
    }
  };

  refreshTasks = async () => {
    if (!this.rawOperation || this.refreshing || this.disposed) return;

    this.refreshing = true;
    const operation = this.rawOperation;
    const version = this.readVersion;
    try {
      const tasks = await this.fetchTasks(operation);
      if (this.disposed || version !== this.readVersion) return;
      await this.updateOperation(operation, tasks);
    } catch (error) {
      if (this.isCurrentRead(version)) {
        this.setState({ taskError: readError(error) });
      }
    } finally {
      this.refreshing = false;
    }
  };

  isCurrentRead = (version) => !this.disposed && this.readVersion === version;

  fetchTasks = async (operation) => {
    const uid = operation?.metadata?.uid;
    if (!uid) return [];

    const result = await request.get(
      `${APIVERSION.operations}/operationtasks`,
      { fieldSelector: `spec.operationRef.uid=${uid}` }
    );
    return result?.items || [];
  };

  updateOperation = async (operation, tasks) => {
    if (!operation || this.disposed) return;

    const version = ++this.readVersion;

    if (
      this.rawOperation?.metadata?.uid &&
      this.rawOperation.metadata.uid !== operation.metadata?.uid
    ) {
      this.manuallySelectedStepID = null;
    }
    this.rawOperation = operation;
    if (!tasks && this.state.operationError) {
      this.setState({ operationError: '' });
    }

    let operationTasks;
    try {
      operationTasks = tasks || (await this.fetchTasks(operation));
    } catch (error) {
      if (this.isCurrentRead(version)) {
        this.setState({ taskError: readError(error) });
      }
      return;
    }
    if (!this.isCurrentRead(version)) return;
    if (this.state.taskError) {
      this.setState({ taskError: '' });
    }
    const result = ObjectMapper.operations(operation, operationTasks);
    const { operationSteps } = result;

    this.store.status = result.status;
    this.store.currentOperation = result;
    this.store.operationSteps = operationSteps;

    let index = this.manuallySelectedStepID
      ? operationSteps.findIndex(
          (step) => step.stepID === this.manuallySelectedStepID
        )
      : -1;

    if (index === -1) {
      const activeIndex = operationSteps.findIndex((step) => !step.isComplete);
      index = activeIndex === -1 ? operationSteps.length - 1 : activeIndex;
      if (this.manuallySelectedStepID) {
        this.manuallySelectedStepID = null;
      }
    }

    if (index >= 0) {
      this.activeByStep(operationSteps[index], index);
    }
  };

  activeByStep = async (step, index, manuallySelected = false) => {
    if (!step) return;

    if (manuallySelected) {
      this.manuallySelectedStepID = step.stepID;
    }
    this.store.currentNodesByStep = step;
    this.store.activeStepIndex = index;
  };

  renderContent = () => (
    <div className={styles['dialog-content']}>
      {this.state.operationError && (
        <Alert
          type="error"
          message={t('Operation read failed')}
          description={this.state.operationError}
          action={<Button onClick={this.loadOperation}>{t('Retry')}</Button>}
        />
      )}
      {this.state.taskError && (
        <Alert
          type="error"
          message={t('Task read failed')}
          description={this.state.taskError}
          action={<Button onClick={this.refreshTasks}>{t('Retry')}</Button>}
        />
      )}
      <div className={styles.container}>
        <LeftSteps activeByStep={this.activeByStep} />
        <RightLogContent />
      </div>
    </div>
  );
}
