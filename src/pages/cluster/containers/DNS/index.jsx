import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Form, Input, Modal, Popover, Select, Space, Table, Tag } from 'antd';
import { observer } from 'mobx-react';
import { Link } from 'react-router-dom';
import i18n from 'core/i18n';
import { useRootStore } from 'stores';
import { APIVERSION } from 'utils/constants';
import request from 'utils/request';

const api = APIVERSION.core;
const listPath = '/cluster/dns';
const domainsPath = `${api}/domains`;
const versioned = (path, version) =>
  `${path}?resourceVersion=${encodeURIComponent(version)}`;
const may = (module, action) => globals.hasPermission({ module, action });
const reportError = (first, second) => {
  const [response, error] = typeof first.ok === 'boolean' ? [first, second] : [second, first];
  return Promise.reject(Object.assign(new Error(error.message), error, { status: response.status }));
};

const phaseColors = { Applied: 'success', Failed: 'error', RemovalFailed: 'error' };
const phaseLabels = {
  Pending: 'Pending DNS sync',
  Applied: 'DNS ConfigMap updated',
  Failed: 'DNS sync failed',
  PendingRemoval: 'Pending DNS cleanup',
  RemovalFailed: 'DNS cleanup failed',
};

const selectedUIDs = (row) => row?.spec?.clusterUIDs || [];
const recordAddresses = (record) => record?.parseRecord?.map(({ type, ip }) => ({ type, ip })) || [];
const sameSet = (left, right) => left.length === right.length && left.every((value) => right.includes(value));
const normalizedName = (value) => value?.toLowerCase().replace(/\.$/, '');
const hostnameFor = (host, domain) => host === '@' ? domain : `${host}.${domain}`;
const selectionLabel = (row, uid) => row.status?.syncTargets?.find((target) => target.clusterUID === uid)?.clusterName || uid;

function Targets({ row, t, summary = false }) {
  const stored = row.status?.syncTargets || [];
  const targets = [
    ...stored,
    ...selectedUIDs(row).filter((uid) => stored.every(({ clusterUID }) => clusterUID !== uid)).map((uid) => ({
      clusterUID: uid,
      clusterName: selectionLabel(row, uid),
      phase: 'Pending',
    })),
  ];
  if (targets.length === 0 && !row.status?.targetsRestricted) return t('No target clusters selected');
  return (
    <Space direction="vertical" size={4}>
      {row.status?.targetsRestricted && <span>{t('DNS target visibility is restricted')}</span>}
      {summary ? Object.entries(phaseLabels).map(([phase, label]) => {
        const count = targets.filter((target) => target.phase === phase).length;
        return count > 0 && <Tag key={phase} color={phaseColors[phase] || 'default'}>{t(label)} {count}</Tag>;
      }) : targets.map((target) => (
        <div key={target.clusterUID}>
          <span>{target.clusterName} </span>
          <Popover content={
            <Space direction="vertical" size={4}>
              {!!target.desiredRevision && <span>{t('Desired DNS revision')} {target.desiredRevision}</span>}
              {!!target.appliedRevision && <span>{t('Applied DNS revision')} {target.appliedRevision}</span>}
            </Space>
          }>
            <Tag color={phaseColors[target.phase] || 'default'}>
              {t(phaseLabels[target.phase] || target.phase)}
            </Tag>
          </Popover>
          {target.lastAttemptAt && <span>{t('Last DNS sync attempt')} {new Date(target.lastAttemptAt).toLocaleString()} </span>}
          {target.message && <span>{target.message}</span>}
        </div>
      ))}
    </Space>
  );
}

function DNSPage({ match, history }) {
  const { t } = i18n;
  const rootStore = useRootStore();
  const allowed = rootStore.config?.dnsManagement === true && may('dns', 'view');
  const name = match.params.domain;
  const domainPath = name && `${domainsPath}/${encodeURIComponent(name)}`;
  const recordsPath = domainPath && `${domainPath}/records`;
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [editor, setEditor] = useState(null);
  const [formError, setFormError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [clusterOptions, setClusterOptions] = useState([]);
  const [notice, setNotice] = useState(null);
  const [form] = Form.useForm();
  const rawHost = Form.useWatch('host', form);
  const hostname = rawHost && rawHost.toLowerCase();
  const clusterSelection = Form.useWatch('clusterUIDs', form) || [];
  const recordName = hostnameFor(hostname, name);
  const fqdn = hostname && name && `${recordName}.`;

  const path = domainPath || domainsPath;
  const load = useCallback(
    () => request.get(path, domainPath ? {} : { paging: "limit=-1,page=1" }, undefined, reportError).then((value) => ({ path, value })),
    [path, domainPath]
  );

  useEffect(() => {
    if (!allowed) return undefined;
    let active = true;
    let timer;
    const poll = async () => {
      try {
        const result = await load();
        if (active) {
          setData(result);
          setError(null);
        }
      } catch (failure) {
        if (active) setError(failure);
      }
      if (active) timer = setTimeout(poll, 5000);
    };
    poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [allowed, load]);

  const refresh = async () => {
    try {
      setData(await load());
      setError(null);
    } catch (failure) {
      setError(failure);
    }
  };

  const isDeleting = (row) => !!(row?.metadata?.deletionTimestamp || row?.spec?.deleteRequested);
  const restricted = (row) => !!row?.status?.targetsRestricted;
  const current = data?.path === path ? data.value : null;

  const open = async (kind, row, record) => {
    setFormError(null);
    setClusterOptions([]);
    setNotice(null);
    const choices = new Map(selectedUIDs(row).map((uid) => [uid, selectionLabel(row, uid)]));
    setEditor({ kind, row, record, version: row?.metadata.resourceVersion });
    const addressList = recordAddresses(record);
    form.setFieldsValue({
      name: '',
      description: row?.spec?.description || '',
      host: record?.rr || '',
      addresses: record ? addressList : [{ type: 'A', ip: '' }],
      clusterUIDs: selectedUIDs(row),
    });
    if (kind === 'settings' && may('clusters', 'view')) {
      try {
        const result = await request.get(`${api}/clusters`, { paging: 'limit=-1,page=1' }, undefined, reportError);
        (result.items || []).forEach((cluster) => {
          if (cluster.status?.phase === 'Running' && !cluster.metadata.deletionTimestamp && cluster.masters?.length && !cluster.metadata.labels?.['kubeclipper.io/clusterProviderName']) {
            choices.set(cluster.metadata.uid, cluster.metadata.name);
          }
        });
        setClusterOptions(Array.from(choices, ([value, label]) => ({ value, label })));
      } catch (failure) {
        setFormError(failure);
      }
    } else if (kind === 'settings') {
      setClusterOptions(Array.from(choices, ([value, label]) => ({ value, label })));
    }
  };

  const save = async (values = {}) => {
    if (!editor || editor.stale || saving) return;
    const { kind, row, record, version } = editor;
    const recordPath = record && `${recordsPath}/${encodeURIComponent(record.rr)}`;
    const send = (method, url, body) => request[method](url, body, undefined, reportError);
    setSaving(true);
    setFormError(null);
    try {
      if (kind === 'create') {
        await send('post', domainsPath, { name: values.name, description: values.description });
      } else if (kind === 'settings') {
        await send('put', versioned(domainPath, version), { description: values.description || '', clusterUIDs: values.clusterUIDs || [] });
      } else if (kind === 'add') {
        await send('post', versioned(recordsPath, version), { host: values.host, addresses: values.addresses });
      } else if (kind === 'edit') {
        await send('put', versioned(recordPath, version), { addresses: values.addresses });
      } else if (kind === 'deleteRecord') {
        await send('delete', versioned(recordPath, version));
      } else {
        await send('delete', versioned(`${domainsPath}/${encodeURIComponent(row.metadata.name)}`, version));
        if (name) history.push(listPath);
      }
    } catch (failure) {
      if (failure.status === 409) {
        if (kind === 'deleteDomain' || kind === 'deleteRecord') {
          setEditor(null);
          setNotice(t('DNS data changed. Review the latest version before deleting.'));
          await refresh();
          return;
        }
        // Record creation is versioned. Only the server's duplicate-host
        // conflict can be resolved by renaming without reloading the domain.
        const host = normalizedName(values.host);
        const duplicateHost = kind === 'add' && failure.reason?.endsWith(`: record "${host}" already exists`);
        if (kind === 'create' || duplicateHost) {
          const field = kind === 'create' ? 'name' : 'host';
          const message = t(kind === 'create' ? 'This DNS domain already exists.' : 'This DNS record already exists.');
          setEditor({ ...editor, duplicate: { name: normalizedName(values[field]), message } });
          form.setFields([{ name: field, errors: [message] }]);
          return;
        }
        if (row) setEditor({ ...editor, stale: true });
      }
      setFormError(failure);
      return;
    } finally {
      setSaving(false);
    }
    setEditor(null);
    if (kind !== 'deleteDomain' || !name) await refresh();
  };

  const reloadVersion = async () => {
    if (saving || !editor?.stale || !editor.row) return;
    const { kind, row, record } = editor;
    const draft = form.getFieldsValue();
    setSaving(true);
    try {
      const rowPath = `${domainsPath}/${encodeURIComponent(row.metadata.name)}`;
      const latest = await request.get(rowPath, {}, undefined, reportError);
      const latestRecord = record && latest.spec?.records?.[record.rr];
      if (name) setData({ path, value: latest });
      if (latest.metadata.uid !== row.metadata.uid || isDeleting(latest) || restricted(latest) ||
        (record && (!latestRecord || latestRecord.createTime !== record.createTime))) {
        setEditor(null);
        setNotice(t('The original DNS object is no longer editable. Open it again to continue.'));
        return;
      }

      const conflicts = [];
      if (kind === 'settings') {
        const oldDescription = row.spec?.description || '';
        const latestDescription = latest.spec?.description || '';
        const oldUIDs = selectedUIDs(row);
        const latestUIDs = selectedUIDs(latest);
        let description = latestDescription;
        let clusterUIDs = latestUIDs;
        if (draft.description !== oldDescription && draft.description !== latestDescription) {
          if (latestDescription === oldDescription) description = draft.description;
          else conflicts.push(`${t('Description')}: ${draft.description}`);
        }
        if (!sameSet(draft.clusterUIDs, oldUIDs) && !sameSet(draft.clusterUIDs, latestUIDs)) {
          if (sameSet(latestUIDs, oldUIDs)) clusterUIDs = draft.clusterUIDs;
          else conflicts.push(`${t('DNS targets')}: ${draft.clusterUIDs.map((uid) => clusterOptions.find(({ value }) => value === uid)?.label || uid).join(', ')}`);
        }
        form.setFieldsValue({ description, clusterUIDs });
        setClusterOptions((options) => [...options, ...latestUIDs.filter((uid) => !options.some(({ value }) => value === uid))
          .map((value) => ({ value, label: selectionLabel(latest, value) }))]);
      } else if (kind === 'edit') {
        const addresses = ['A', 'AAAA'].flatMap((type) => {
          const family = (items) => items.filter((item) => item.type === type).map(({ ip }) => ip);
          const original = family(recordAddresses(record));
          const incoming = family(recordAddresses(latestRecord));
          const userValues = family(draft.addresses || []);
          if (sameSet(userValues, original) || sameSet(userValues, incoming)) return incoming.map((ip) => ({ type, ip }));
          if (sameSet(incoming, original)) return userValues.map((ip) => ({ type, ip }));
          conflicts.push(`${type}: ${userValues.join(', ')}`);
          return incoming.map((ip) => ({ type, ip }));
        });
        form.setFieldsValue({ addresses });
      }
      setEditor({ kind, row: latest, record: latestRecord, version: latest.metadata.resourceVersion, reloaded: true, conflicts });
      setFormError(null);
    } catch (failure) {
      if (failure.status === 404) {
        setEditor(null);
        setNotice(t('The original DNS object is no longer editable. Open it again to continue.'));
      } else {
        setFormError(failure);
      }
    } finally {
      setSaving(false);
    }
  };

  if (!allowed) return null;

  const duplicateRule = {
    validator: (_, value) => {
      const { duplicate } = editor || {};
      return duplicate && normalizedName(value) === duplicate.name
        ? Promise.reject(new Error(duplicate.message))
        : Promise.resolve();
    },
  };
  const deleting = isDeleting(current);
  const deleteEditor = ['deleteRecord', 'deleteDomain'].includes(editor?.kind);
  const unbound = editor?.kind === 'settings' ? selectedUIDs(editor.row).filter((uid) => !clusterSelection.includes(uid)) : [];
  const titles = {
    create: 'Create DNS domain',
    settings: 'DNS sync settings',
    add: 'Add DNS record',
    edit: 'Edit DNS record',
    deleteRecord: 'Delete DNS record',
    deleteDomain: 'Delete DNS domain',
  };
  const domains = current?.items || [];
  const records = Object.values(current?.spec?.records || {});

  return (
    <Card
      title={name ? <Space><Link to={listPath}>{t('DNS Management')}</Link>{name}</Space> : t('DNS Management')}
      extra={
        name ? (
          <Space>
            {current && !deleting && !restricted(current) && may('dns', 'edit') && (
              <Button onClick={() => open('settings', current)}>{t('DNS sync settings')}</Button>
            )}
            {current && !deleting && !restricted(current) && may('dns', 'create') && (
              <Button type="primary" onClick={() => open('add', current)}>{t('Add DNS record')}</Button>
            )}
          </Space>
        ) : may('dns', 'create') && (
          <Button type="primary" onClick={() => open('create')}>{t('Create DNS domain')}</Button>
        )
      }
    >
      {rootStore.config?.dnsSyncPaused && <Alert type="info" showIcon message={t('DNS sync is paused')} />}
      {notice && <Alert type="warning" showIcon message={notice} />}
      {error && <Alert type="error" showIcon message={error.message || t('Could not load DNS data')} />}
      {name ? (
        <>
          {current && <Targets row={current} t={t} />}
          {deleting && <Alert type="info" showIcon message={t('DNS domain is being deleted')} />}
          <Table
            rowKey="rr"
            loading={!current && !error}
            dataSource={records}
            columns={[
              { title: t('Full DNS name'), dataIndex: 'rr', render: (host) => hostnameFor(host, name) },
              { title: t('IP Address'), dataIndex: 'parseRecord', render: (addresses) => addresses.map(({ type, ip }) => `${type} ${ip}`).join(', ') },
              {
                title: t('Actions'),
                render: (_, record) => !deleting && !restricted(current) && (
                  <Space>
                    {may('dns', 'edit') && <Button type="link" onClick={() => open('edit', current, record)}>{t('Edit DNS record')}</Button>}
                    {may('dns', 'delete') && <Button type="link" danger onClick={() => open('deleteRecord', current, record)}>{t('Delete DNS record')}</Button>}
                  </Space>
                ),
              },
            ]}
          />
          {records.length > 0 && (
            <details>
              <summary>{t('Verify resolution from a Pod')}</summary>
              {['A', 'AAAA'].map((type) => {
                const record = records.find((item) => recordAddresses(item).some((address) => address.type === type));
                return record && <div key={type}><code>kubectl exec &lt;pod&gt; -- nslookup -type={type} {hostnameFor(record.rr, name)}.</code></div>;
              })}
            </details>
          )}
        </>
      ) : (
        <Table
          rowKey={(row) => row.metadata.uid}
          loading={!current && !error}
          dataSource={domains}
          columns={[
            { title: t('Name'), render: (_, row) => <Link to={`${listPath}/${encodeURIComponent(row.metadata.name)}`}>{row.metadata.name}</Link> },
            { title: t('Description'), render: (_, row) => row.spec?.description },
            { title: t('DNS records'), render: (_, row) => row.status?.count || 0 },
            { title: t('DNS targets'), render: (_, row) => <Targets row={row} t={t} summary /> },
            { title: t('Actions'), render: (_, row) => isDeleting(row) ? t('DNS domain is being deleted') :
              !restricted(row) && may('dns', 'delete') && <Button type="link" danger onClick={() => open('deleteDomain', row)}>{t('Delete DNS domain')}</Button> },
          ]}
        />
      )}
      <Modal
        visible={!!editor}
        title={editor ? t(titles[editor.kind]) : undefined}
        onCancel={() => !saving && setEditor(null)}
        confirmLoading={saving}
        okButtonProps={{ disabled: !!editor?.stale }}
        onOk={() => deleteEditor ? save() : form.submit()}
        forceRender
      >
        {formError && (
          <Alert
            type="error"
            showIcon
            message={formError.status === 409 && editor?.stale ? t('DNS data changed. Reload the latest version before submitting again.') : formError.message || t('Could not save DNS changes')}
            action={editor?.stale ? <Button onClick={reloadVersion}>{t('Reload latest DNS version')}</Button> : null}
          />
        )}
        {editor?.reloaded && (
          <Alert
            type="info"
            showIcon
            message={t('Latest DNS version loaded. Review it before submitting your changes.')}
            description={editor.conflicts.length > 0 && (
              <details>
                <summary>{t('Conflicting values from your draft')}</summary>
                {editor.conflicts.map((value) => <div key={value}>{value}</div>)}
              </details>
            )}
          />
        )}
        {deleteEditor ? (
          <>
            <p>{editor.record ? hostnameFor(editor.record.rr, editor.row.metadata.name) : editor.row.metadata.name}</p>
            <p>{t('This change affects the following DNS targets.')}</p>
            <Targets row={editor.row} t={t} />
          </>
        ) : (
          <Form form={form} layout="vertical" onFinish={save} preserve={false}>
            {editor?.kind === 'create' && (
              <Form.Item name="name" label={t('Name')} rules={[{ required: true }, duplicateRule]}><Input /></Form.Item>
            )}
            {['create', 'settings'].includes(editor?.kind) && (
              <Form.Item name="description" label={t('Description')}><Input.TextArea /></Form.Item>
            )}
            {editor?.kind === 'settings' && (
              <Form.Item name="clusterUIDs" label={t('DNS targets')}>
                <Select mode="multiple" optionFilterProp="label" options={clusterOptions} />
              </Form.Item>
            )}
            {unbound.length > 0 && (
              <Alert type="warning" message={t('This change affects the following DNS targets.')}
                description={unbound.map((uid) => selectionLabel(editor.row, uid)).join(', ')} />
            )}
            {editor?.kind === 'add' && (
              <Form.Item name="host" label={t('DNS host')} rules={[{ required: true }, { pattern: /^(@|[a-z0-9-]+(\.[a-z0-9-]+)*)$/i, message: t('Enter a relative DNS host name') }, duplicateRule]} extra={t('Use @ for the domain itself.')}>
                <Input />
              </Form.Item>
            )}
            {editor?.kind === 'add' && fqdn && <p>{t('Full DNS name')} <code>{fqdn}</code></p>}
            {['add', 'edit'].includes(editor?.kind) && (
              <Form.List name="addresses">
                {(fields, { add, remove }) => (
                  <>
                    {fields.map(({ key, name: index }) => (
                      <Space key={key} align="baseline">
                        <Form.Item name={[index, 'type']} label={t('Type')} rules={[{ required: true }]}>
                          <Select style={{ width: 95 }} options={['A', 'AAAA'].map((type) => ({ label: type, value: type }))} />
                        </Form.Item>
                        <Form.Item name={[index, 'ip']} label={t('IP Address')} rules={[{ required: true }]}>
                          <Input />
                        </Form.Item>
                        {fields.length > 1 && <Button type="link" onClick={() => remove(index)}>{t('Remove')}</Button>}
                      </Space>
                    ))}
                    {fields.length < 32 && <Button type="dashed" onClick={() => add({ type: 'A' })}>{t('Add IP Address')}</Button>}
                  </>
                )}
              </Form.List>
            )}
          </Form>
        )}
      </Modal>
    </Card>
  );
}

export default observer(DNSPage);
