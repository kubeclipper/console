/*
 * Copyright KubeClipper Authors.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import React from 'react';
import { Alert, Button, Card, Checkbox, Table, Tag } from 'antd';
import styles from './index.less';

function statusTag(status) {
  switch (status) {
    case 'passed':
      return <Tag color="success">{t('Passed')}</Tag>;
    case 'warning':
      return <Tag color="warning">{t('Warning')}</Tag>;
    case 'failed':
      return <Tag color="error">{t('Failed')}</Tag>;
    default:
      return <Tag>{t('Unverified')}</Tag>;
  }
}

function renderMetric(checks, name) {
  const results = checks.filter((check) => check.name === name);
  if (!results.length) {
    return '–';
  }
  return results.map(({ actual, expected, path, reason, status }) => {
    const value = status === 'skipped' ? t('Not applicable') : actual;
    return (
      <div key={path || name} className="cluster-preflight-metric">
        {path && <code>{path}</code>}
        {(value || !reason) && <div>{value || '–'}</div>}
        {reason && <div>{reason}</div>}
        {reason && expected && <div>{expected}</div>}
      </div>
    );
  });
}

export default function Preflight({ result, onRetry, onAccept }) {
  const { report, plan, loading, error, accepted } = result;
  const checking = loading || (!report && !error);
  const columns = [
    {
      title: t('Node'),
      key: 'node',
      render: (_, node) => (
        <>
          <strong>{node.ip || node.id}</strong>
          <div>
            {node.role === 'control-plane' ? t('Master Node') : t('Worker')}
          </div>
        </>
      ),
    },
    ...[
      { key: 'cpu', title: t('CPU') },
      { key: 'memory', title: t('Memory') },
      { key: 'disk', title: t('Available Disk') },
      { key: 'ports', title: t('TCP Ports') },
      { key: 'glibc', title: 'glibc' },
    ].map(({ key, title }) => ({
      title,
      key,
      render: (_, node) => renderMetric(node.checks, key),
    })),
    {
      title: t('Status'),
      key: 'status',
      render: (_, node) => (
        <>
          {statusTag(node.status)}
          {node.checks
            .filter((check) => check.name === 'agent')
            .map((check) => (
              <div key={check.name}>{check.reason}</div>
            ))}
        </>
      ),
    },
  ];
  return (
    <Card
      className="cluster-preflight"
      title={t('Node Preflight')}
      extra={
        <Button
          onClick={onRetry}
          loading={checking}
          data-action="preflight-retry"
        >
          {checking ? t('Checking') : t('Run preflight again')}
        </Button>
      }
    >
      {error && <Alert type="error" showIcon message={error} />}
      {plan?.components?.length > 0 && (
        <dl className={styles.preflightPlan} aria-label={t('OCI artifact plan')}>
          {plan.components.map(({ slot, name, version, arch }) => (
            <div key={slot}>
              <dt>{name}</dt>
              <dd>
                {version}{' '}
                <span className={styles.preflightArch}>{arch || plan.arch}</span>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {report && (
        <Table
          size="small"
          rowKey="id"
          pagination={false}
          columns={columns}
          dataSource={report.nodes}
          scroll={{ x: 900 }}
        />
      )}
      {report?.status === 'warning' && (
        <Checkbox checked={!!accepted} onChange={onAccept}>
          {t('I understand the preflight warnings and want to continue.')}
        </Checkbox>
      )}
    </Card>
  );
}
