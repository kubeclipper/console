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
import { Alert, Card, Table } from 'antd';

export default function UpgradeProgress({ upgrade }) {
  if (!upgrade) return null;

  const columns = [
    {
      title: t('Node'),
      key: 'node',
      render: (_, node) => node.hostname || node.uid,
    },
    {
      title: 'API Server',
      key: 'api',
      render: (_, node) => (node.master ? node.apiVersion || t('Unknown') : '–'),
    },
    {
      title: 'Kubelet',
      key: 'kubelet',
      render: (_, node) => node.kubeletVersion || t('Unknown'),
    },
    {
      title: t('Status'),
      key: 'status',
      render: (_, node) => (
        <>
          <div>{node.step || t('Unknown')}</div>
          {node.maintenanceOwner && <div>{t('Under maintenance')}</div>}
          {node.originallyUnschedulable && <div>{t('Previously cordoned')}</div>}
          {node.recovery && <div>{node.recovery}</div>}
          {node.lastError && <div>{node.lastError}</div>}
        </>
      ),
    },
  ];

  return (
    <Card
      size="small"
      title={`${t('Cluster Upgrade')} · ${upgrade.sourceVersion} → ${upgrade.targetVersion}`}
      extra={upgrade.stage}
    >
      <p>
        {t('Operation Name')} {upgrade.operationName}
      </p>
      {upgrade.lastError && (
        <Alert showIcon type="warning" message={upgrade.lastError} />
      )}
      <Table
        size="small"
        rowKey="uid"
        columns={columns}
        dataSource={upgrade.nodes}
        pagination={{ hideOnSinglePage: true }}
      />
    </Card>
  );
}
