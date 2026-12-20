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

import React, { useEffect, useRef, useMemo } from 'react';
import {
  CaretRightOutlined,
  CaretDownOutlined,
  CheckCircleFilled,
  CloseCircleFilled,
} from '@ant-design/icons';
import { Alert, Button, Spin } from 'antd';
import { observer } from 'mobx-react';
import styles from './index.less';
import { useRootStore } from 'stores';
import LogStore from 'stores/log';
import { formatSeconds } from 'utils';
import { useInterval } from 'hooks';

function LogItemContent({ isExpand, isLoading, logdata, logError }) {
  const output = useRef(null);
  const follow = useRef(true);

  useEffect(() => {
    if (!isExpand) follow.current = true;
    const element = output.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  }, [isExpand, logdata]);

  const onScroll = ({ currentTarget }) => {
    const { scrollHeight, scrollTop, clientHeight } = currentTarget;
    follow.current = scrollHeight - scrollTop - clientHeight <= 1;
  };

  if (!isExpand || (logError && !logdata)) return null;
  return (
    <div className={styles['log-output']}>
      <div className={styles['log-output-title']}>{t('Execution logs')}</div>
      {isLoading && !logdata ? (
        <Spin className={styles['spin-center']} />
      ) : (
        <pre
          ref={output}
          className={styles['log-item-content']}
          onScroll={onScroll}
        >
          {logdata || t('No log output yet')}
        </pre>
      )}
    </div>
  );
}

const LogItem = observer((props) => {
  const {
    nodeStatus,
    taskName,
    logStore,
    runtime,
    nodes,
    index,
    reason,
    message,
    previousAttempt,
  } = props;
  const initiallyExpanded = useRef(index === 0);

  const taskFinished = ['Succeeded', 'Failed', 'TimedOut', 'Canceled'].includes(
    nodeStatus
  );
  logStore.isStepFinished = taskFinished;
  const {
    logdata,
    logError,
    isExpand,
    isLoading,
    cumulativeSize,
    isStepFinished,
  } = logStore;

  const params = {
    taskName,
    offset: cumulativeSize,
  };

  useEffect(() => {
    if (initiallyExpanded.current && taskName) logStore.isExpand = true;
    return () => logStore.logReset();
  }, [logStore, taskName]);

  useEffect(() => {
    if (logStore.isExpand && taskName) {
      logStore.fetchStepLog({ taskName, offset: logStore.cumulativeSize });
    }
  }, [taskName, nodeStatus, logStore]);

  useInterval(
    () => {
      logStore.fetchStepLog(params);
    },
    isExpand && !isStepFinished && taskName ? 2000 : null
  );

  const toggleExpand = async () => {
    if (!taskName) return;

    if (!isExpand) {
      logStore.isExpand = true;
      await logStore.getStepLog(params);
    } else {
      logStore.logReset();
      logStore.isExpand = false;
    }
  };

  const failed = ['Failed', 'TimedOut', 'Canceled'].includes(nodeStatus);
  const failureTitles = {
    Canceled: 'Task canceled',
    TimedOut: 'Task timed out',
  };
  const readableReason =
    reason === 'OperationDeadlineExceededBeforeStart'
      ? t('Operation timed out before this task started')
      : reason;
  const detail =
    message !== reason && message !== readableReason ? message : '';
  const statusClass = failed
    ? 'status-failed'
    : nodeStatus === 'Succeeded'
    ? 'status-succeeded'
    : 'status-running';

  return (
    <div className={styles.LogItem}>
      <button
        type="button"
        className={styles.LogItem__title}
        onClick={toggleExpand}
        disabled={!taskName}
        aria-expanded={isExpand}
      >
        <span className={styles['node-heading']}>
          {isExpand ? <CaretDownOutlined /> : <CaretRightOutlined />}
          <strong>{nodes.ipv4 || nodes.id}</strong>
          {nodes.ipv4 && nodes.id !== nodes.ipv4 && (
            <span className={styles['node-id']}>{nodes.id}</span>
          )}
        </span>
        <span className={styles.logitem_status}>
          {failed && previousAttempt && <span>{t('Previous attempt')}</span>}
          <span className={styles[statusClass]}>
            {failed && <CloseCircleFilled />}
            {nodeStatus === 'Succeeded' && <CheckCircleFilled />}
            {t(nodeStatus)}
          </span>
          {runtime && <span className={styles.runtime}>{runtime}</span>}
        </span>
      </button>
      {(readableReason || detail) && (
        <div
          className={failed ? styles.failure : styles.progress}
          role={failed ? 'alert' : undefined}
        >
          {failed && (
            <strong>
              {t(failureTitles[nodeStatus] || 'Task execution failed')}
            </strong>
          )}
          {readableReason && <code>{readableReason}</code>}
          {detail && <span>{detail}</span>}
        </div>
      )}
      {logError && (
        <Alert
          type="warning"
          showIcon
          message={t('Failed to load task logs')}
          description={logError}
          action={
            <Button size="small" onClick={() => logStore.getStepLog(params)}>
              {t('Retry loading logs')}
            </Button>
          }
        />
      )}
      <LogItemContent
        isExpand={isExpand}
        logError={logError}
        logdata={logdata}
        isLoading={isLoading}
      />
    </div>
  );
});

function RightLogContent() {
  const { operationStore } = useRootStore();
  const { currentNodesByStep, activeStepIndex } = operationStore;
  const logStores = useRef(new Map());

  return useMemo(() => {
    const nodes = currentNodesByStep?.nodes || [];
    const statuses = currentNodesByStep?.status || [];
    return (
      <div className={styles.right}>
        {nodes.map((item, index) => {
          const taskStatus = statuses[index] || {};
          const taskName = taskStatus.taskName || item.taskName;
          const storeKey =
            taskStatus.taskUID ||
            taskName ||
            `${currentNodesByStep.stepID}-${
              item.uid || item.name || item.id || 'node'
            }-${index}`;
          if (!logStores.current.has(storeKey)) {
            logStores.current.set(storeKey, new LogStore());
          }
          return (
            <LogItem
              key={storeKey}
              logStore={logStores.current.get(storeKey)}
              nodeStatus={taskStatus.status || 'Pending'}
              reason={taskStatus.reason}
              message={taskStatus.message}
              previousAttempt={taskStatus.previousAttempt}
              taskName={taskName}
              runtime={
                taskStatus.startAt
                  ? formatSeconds(taskStatus.startAt, taskStatus.endAt)
                  : ''
              }
              nodes={item}
              index={index}
            />
          );
        })}
      </div>
    );
  }, [currentNodesByStep, activeStepIndex]);
}

export default observer(RightLogContent);
