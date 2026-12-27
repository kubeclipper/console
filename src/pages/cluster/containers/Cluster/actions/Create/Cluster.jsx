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
import { observer } from 'mobx-react';
import { toJS } from 'mobx';
import BaseForm from 'components/Form';
import { rootStore } from 'stores';
import { fqdn, path } from 'utils/regex';
import { isIPv4, isIpv6, isDomain, isDomainPort, isIp } from 'utils/validate';
import {
  clusterParams,
  IPVersionOptions,
  proxyModeOptions,
  containerRuntimeOption,
  networkPluginOption,
  calicoModeOption,
  podNetworkUnderlayOptions,
  inputHelpByUnderlayType,
} from 'resources/cluster';
import KeyValueInput from 'components/FormItem/KeyValueInput';
import { versionCompare } from 'utils';
import { find, filter, get } from 'lodash';
import { registryAddress, registryAddressError } from 'utils/registry';
import request from 'utils/request';

const cidrRegex = require('cidr-regex');

const {
  nodeStore,
  regionStore,
  clusterStore,
  registryStore,
  backupPointStore,
} = rootStore;

@observer
export default class Cluster extends BaseForm {
  init() {
    this.store = clusterStore;
    this.nodeStore = nodeStore;
    this.regionStore = regionStore;
    this.registryStore = registryStore;
    this.backupPointStore = backupPointStore;

    this.formReady = Promise.all([
      this.loadRegistries(),
      this.loadCreationMetadata(),
    ]);
  }

  componentDidMount() {
    super.componentDidMount();
    this.loadBackupPoints();
  }

  unMountActions = () => this.backupPointRequest?.abort();

  allowed = () => Promise.resolve();

  get isStep() {
    return true;
  }

  get defaultValue() {
    return {
      ...clusterParams,
      ...this.props.context,
    };
  }

  get labelCol() {
    return {
      xs: { span: 7 },
      sm: { span: 5 },
    };
  }

  get wrapperCol() {
    return {
      xs: { span: 10 },
      sm: { span: 8 },
    };
  }

  async loadBackupPoints() {
    this.backupPointRequest?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    this.backupPointRequest = controller;
    this.setState({ backupPointStatus: 'loading' });
    try {
      // The wizard owns this snapshot. Reading through fetchList would reset
      // the shared Backup Space page before the request even finishes.
      const result = await request.get(
        this.backupPointStore.getListUrl(),
        { limit: -1, page: 1 },
        { signal }
      );
      if (signal.aborted) return;
      if (result?.items !== null && !Array.isArray(result?.items)) {
        throw new Error('Invalid backup space list');
      }
      const backupPointOptions = this.backupPointStore.getListData(
        result,
        ({ metadata: { name } }) => ({ value: name, label: name })
      );
      this.setState({ backupPointStatus: 'loaded', backupPointOptions }, () => {
        if (signal.aborted) return;
        const form = this.formRef.current;
        if (form?.getFieldError('backupPoint').length) {
          form.validateFields(['backupPoint']).catch(() => {
            // Ant Design displays the current validation error on the field.
          });
        }
      });
    } catch (error) {
      if (!signal.aborted) {
        this.setState({
          backupPointStatus: [401, 403].includes(error?.status)
            ? 'forbidden'
            : 'error',
        });
      }
    }
  }

  backupPointValidationMessage(value) {
    if (!value) return null;
    if (this.state.backupPointStatus !== 'loaded') {
      return t('The selected backup space must be verified before continuing.');
    }
    return this.getBackupPointOptions.some((option) => option.value === value)
      ? null
      : t(
          'The selected backup space no longer exists. Select another backup space.'
        );
  }

  checkBackupPoint = (_, value) => {
    const message = this.backupPointValidationMessage(value);
    return message ? Promise.reject(message) : Promise.resolve();
  };

  clearBackupPoint = () => {
    this.updateFormValue('backupPoint', undefined);
    this.updateContext({ backupPoint: undefined });
  };

  async loadCreationMetadata() {
    try {
      await this.store.fetchCreationMetadata({ limit: -1 });
      this.setState({ metadataError: false });
      await this.initVersions();
      if (!this.props.context.imageRegistry) {
        const imageRegistry = this.store.defaultImageRegistry;
        await this.updateContext({ imageRegistry });
        this.updateFormValue('imageRegistry', imageRegistry || undefined);
      }
    } catch (error) {
      this.setState({ metadataError: true });
    }
  }

  async loadRegistries() {
    try {
      await this.registryStore.fetchList({ limit: -1 });
      this.setState({ registryError: false });
    } catch (error) {
      this.setState({ registryError: true });
    }
  }

  initVersions = async () => {
    const { context } = this.props;
    const versions = this.availableVersions;
    const current = context.kubernetesVersion
      ? versions.find((item) => item.value === context.kubernetesVersion)
      : versions[0];
    const currentVersions = this.getCurrentVersionsByK8s(current);
    ['containerdVersion', 'dockerVersion', 'calicoVersion'].forEach((key) => {
      currentVersions[key] = context[key] || currentVersions[key];
    });
    const kubernetesVersion = context.kubernetesVersion || current?.value;
    await this.updateContext({
      kubernetesVersions: versions,
      kubernetesVersion,
      ...currentVersions,
    });
    this.updateFormVersions({
      kubernetesVersion,
      ...currentVersions,
    });
  };

  onImageRegistryChange = (imageRegistry) => {
    this.updateContext({ imageRegistry });
  };

  checkImageRegistry = (rule, value) => {
    if (!value) return Promise.resolve();
    const registry = (this.registryStore.list.data || []).find(
      (item) => item.name === value
    );
    if (!registry)
      return Promise.reject(
        t(
          'The selected image registry no longer exists. Select another source.'
        )
      );
    const error = registryAddressError(registry);
    return error ? Promise.reject(t(error)) : Promise.resolve();
  };

  updateFormVersions(versions) {
    const {
      kubernetesVersion,
      containerdVersion,
      dockerVersion,
      calicoVersion,
    } = versions;

    this.updateFormValue('kubernetesVersion', kubernetesVersion);
    this.updateFormValue('containerdVersion', containerdVersion);
    this.updateFormValue('dockerVersion', dockerVersion);
    this.updateFormValue('calicoVersion', calicoVersion);
  }

  getCurrentVersionsByK8s = (kubernetesVersion) => {
    const cri = get(kubernetesVersion, 'version_control.cri', []);
    const cni = get(kubernetesVersion, 'version_control.cni', []);

    const containerdVersions = filter(cri, ['name', 'containerd']);
    const dockerVersions = filter(cri, ['name', 'docker']);
    const calicoVersions = filter(cni, ['name', 'calico']);

    const containerdVersionArr = find(containerdVersions, ['default', true]);
    const dockerVersionArr = find(dockerVersions, ['default', true]);
    const calicoVersionArr = find(calicoVersions, ['default', true]);

    return {
      containerdVersions,
      containerdVersion: containerdVersionArr?.version,
      dockerVersions,
      dockerVersion: dockerVersionArr?.version,
      calicoVersions,
      calicoVersion: calicoVersionArr?.version,
    };
  };

  get getBackupPointOptions() {
    return this.state.backupPointStatus === 'loaded'
      ? this.state.backupPointOptions
      : [];
  }

  get backupPointExtra() {
    const { backupPointStatus } = this.state;
    const { backupPoint } = this.props.context;
    const canRetry = backupPointStatus === 'error';
    const forbidden = backupPointStatus === 'forbidden';
    const missing =
      backupPointStatus === 'loaded' &&
      this.backupPointValidationMessage(backupPoint);
    if (!canRetry && !forbidden && !missing) return null;

    return (
      <span>
        {canRetry && (
          <>
            {t('Unable to load backup spaces.')}{' '}
            <a onClick={() => this.loadBackupPoints()}>{t('Retry')}</a>{' '}
          </>
        )}
        {forbidden && (
          <>{t('You do not have permission to view backup spaces.')} </>
        )}
        {backupPoint && (
          <a onClick={this.clearBackupPoint}>{t('Clear backup space')}</a>
        )}
      </span>
    );
  }

  get registryOptions() {
    return [
      ...toJS(this.registryStore.list.data || []).map((registry) => {
        const error = registryAddressError(registry);
        return {
          value: registry.name,
          label: `${registry.name}${
            error ? ` — ${t('Invalid registry address')}` : ''
          } (${registryAddress(registry)})`,
          title: error ? t(error) : registryAddress(registry),
          disabled: !!error,
        };
      }),
    ];
  }

  get registryExtra() {
    if (this.state.registryError)
      return (
        <span>
          {t('Unable to load image registries.')}{' '}
          <a onClick={() => this.loadRegistries()}>{t('Retry')}</a>
        </span>
      );
    const { imageRegistry } = this.props.context;
    const registry = (this.registryStore.list.data || []).find(
      (item) => item.name === imageRegistry
    );
    if (registry)
      return registryAddressError(registry)
        ? t(registryAddressError(registry))
        : null;
    if (imageRegistry)
      return t(
        'The selected image registry no longer exists. Select another source.'
      );
    if (!this.registryOptions.length)
      return t('Please configure a Registry resource first');
    if (this.store?.defaultImageRegistryError)
      return t('Unable to read the platform default registry. Select an image registry.');
    return t('Select an image registry. No platform default is configured.');
  }

  get availableVersions() {
    const data = this.store.versions;
    return data.map(({ version, version_control, archs }) => ({
      value: version,
      label: version,
      version_control,
      extra: archs,
    }));
  }

  getMetaVersion(data) {
    return (data || []).map(({ version }) => ({
      value: version,
      label: version,
    }));
  }

  // eslint-disable-next-line no-unused-vars
  checkVip = (rule, value) =>
    // const existNodeList = nodeStore.list.data.some((v) => v.ip === value);
    // if (!value) {
    //   return Promise.reject(t('Please input vip！'));
    // }
    // if (existNodeList) {
    //   return Promise.reject(t('The ip is already occupied！'));
    // }
    Promise.resolve(true);

  get isDocker() {
    const type = this.state.containerRuntimeType;
    return type === 'docker';
  }

  get nameForStateUpdate() {
    return [
      'containerRuntimeType',
      'IPVersion',
      'cniType',
      'calicoMode',
      'pod_network_underlay',
      'pod_network_underlay_v6',
      'externalCA',
    ];
  }

  get isExternalCA() {
    const { externalCA } = this.state;

    return !!externalCA;
  }

  get isCalico() {
    const { cniType } = this.state;

    return cniType === 'calico';
  }

  get isDualStack() {
    const { IPVersion } = this.state;

    return IPVersion === 'IPv4+IPv6';
  }

  checkIpOrDomain = (rule, value) => {
    const { pod_network_underlay } = this.state;
    if (pod_network_underlay === 'can-reach') {
      if (isIPv4(value) || isDomain(value)) {
        return Promise.resolve(true);
      } else {
        return Promise.reject(
          t(
            'Please enter a legal ip or domain, such as: 10.0.0.1、baidu.com、www.google.com'
          )
        );
      }
    }

    return Promise.resolve(true);
  };

  checkIpOrDomainV6 = (rule, value) => {
    const { pod_network_underlay } = this.state;
    if (pod_network_underlay === 'can-reach') {
      if (isIpv6(value) || isDomain(value)) {
        return Promise.resolve(true);
      } else {
        return Promise.reject(
          t(
            'Please enter a legal ip or domain, such as: 3001:db8::200、baidu.com、www.google.com'
          )
        );
      }
    }

    return Promise.resolve(true);
  };

  checkCertSANs = (rule, value = []) => {
    const checkFunc = (item) => {
      if (!item) return true;
      if (isIPv4(item) || isDomain(item)) {
        return true;
      }
      return false;
    };

    const isInValide = value.some((it) => !checkFunc(it.value));

    if (isInValide) {
      return Promise.reject(t('Please enter a legal ip or domain'));
    }

    return Promise.resolve(true);
  };

  checkK8sVersion = (rule, value) => {
    if (this.state.metadataError)
      return Promise.reject(t('Unable to load versions. Please retry.'));
    const { arch } = this.props.context;
    const { versions } = this.store;
    const current = versions.find((item) => item.version === value);
    if (current?.archs.includes(arch)) {
      return Promise.resolve(true);
    }
    return Promise.reject(t('The selected node and schema are inconsistent'));
  };

  checkLabels = (rule, value = []) => {
    const checkFunc = (item) => {
      if (!item) return true;
      if ((item.key && item.value) || (!item.key && !item.value)) {
        return true;
      }
      return false;
    };

    const isInValide = value.some((it) => !checkFunc(it.value));

    if (isInValide) {
      return Promise.reject(t('Please enter legal label'));
    }

    return Promise.resolve(true);
  };

  onK8SVersionChange = async (value) => {
    const isAfter20 = versionCompare('v1.20.0', value) <= 0;
    const isAfter24 = versionCompare('v1.24.0', value) <= 0;

    const containerRuntimeType = isAfter20 ? 'containerd' : 'docker';
    this.updateFormValue('containerRuntimeType', containerRuntimeType);
    this.setState({
      containerRuntimeType,
    });

    const kubernetesVersion = this.props.context.kubernetesVersions.find(
      (item) => item.value === value
    );

    const currentVersions = this.getCurrentVersionsByK8s(kubernetesVersion);

    await this.updateContext({
      isAfter24,
      kubernetesVersion: value,
      ...currentVersions,
    });

    this.updateFormVersions({
      kubernetesVersion: value,
      ...currentVersions,
    });
  };

  checkIP = async (_, value) => {
    const { ip } = value;
    if (ip && !isIp(ip)) {
      return Promise.reject(t('IP invalid'));
    }
    return Promise.resolve();
  };

  get formItems() {
    const { pod_network_underlay, pod_network_underlay_v6 } = this.state;
    const { isAfter24 = false } = this.props.context;

    const underlayInputHelp =
      inputHelpByUnderlayType[pod_network_underlay] || '';
    const underlayInputHelpV6 =
      inputHelpByUnderlayType[pod_network_underlay_v6] || '';

    const runtimeOption = isAfter24
      ? containerRuntimeOption.filter(({ value }) => value === 'containerd')
      : containerRuntimeOption;

    return [
      [
        {
          name: 'kubernetesVersion',
          label: t('K8S Version'),
          type: 'select-value',
          required: true,
          options: this.props.context.kubernetesVersions || [],
          validator: this.checkK8sVersion,
          onChange: this.onK8SVersionChange,
          extra: this.state.metadataError ? (
            <span>
              {t(
                'Unable to load versions. Please retry.'
              )}{' '}
              <a onClick={() => this.loadCreationMetadata()}>{t('Retry')}</a>
            </span>
          ) : null,
        },
        {
          name: 'imageRegistry',
          label: t('Image Registry'),
          type: 'select',
          options: this.registryOptions,
          tip: t(
            'Used to pull container images for Kubernetes, Calico and other components.'
          ),
          onChange: this.onImageRegistryChange,
          rules: [
            { required: true, message: t('Please select a Registry resource') },
            { validator: this.checkImageRegistry },
          ],
          extra: this.registryExtra,
        },
        {
          name: 'etcdDataDir',
          label: t('{name} Data Dir', { name: 'ETCD' }),
          type: 'input',
          maxLength: 256,
          placeholder: t('Please input {name} data dir', { name: 'ETCD' }),
          tip: t('{name} Data Dir', { name: 'ETCD' }),
          rules: [
            {
              pattern: path,
              message: t('Please input correct path'),
              required: true,
            },
          ],
        },
        {
          name: 'kubeletDataDir',
          label: t('{name} Data Dir', { name: 'kubelet' }),
          type: 'input',
          maxLength: 256,
          placeholder: t('Please input {name} data dir', { name: 'kubelet' }),
          rules: [
            {
              pattern: path,
              message: t('Please input correct path'),
              required: true,
            },
          ],
        },
        {
          name: 'externalCA',
          label: t('Custom Certificate'),
          type: 'check',
          content: t('Custom Certificate'),
        },
        {
          name: 'externalCaKey',
          label: t('CA Key'),
          type: 'textarea',
          hidden: !this.isExternalCA,
        },
        {
          name: 'externalCaCert',
          label: t('CA Certificate'),
          type: 'textarea',
          hidden: !this.isExternalCA,
        },
        // certSANs 数组string， 填 ip 和域名
        {
          name: 'certSANs',
          label: t('CertSANs'),
          type: 'array-input',
          isInput: true,
          width: '100%',
          placeholder: t('Please input certSANs ip or dns'),
          tip: t('k8s cluster  certSANs ip or dns.'),
          validator: this.checkCertSANs,
        },
      ],
      [
        {
          name: 'containerRuntimeType',
          label: t('Container Runtime'),
          type: 'select',
          required: true,
          options: runtimeOption,
          tip: t(
            'K8S version before the v1.20.0, container runtime default docker, and then default containerd, after v1.24.0 not support docker.'
          ),
        },
        // docker
        {
          name: 'dockerVersion',
          label: t('Docker Version'),
          type: 'select',
          // options: this.props.context.dockerVersions,
          options: this.getMetaVersion(this.props.context.dockerVersions),
          hidden: !this.isDocker,
          rules: [
            {
              pattern: /^\d+(?:\.\d+){2}$/,
              message: t(
                'Please enter the version in correct format, such as X.Y.Z'
              ),
            },
          ],
        },
        {
          name: 'dockerRootDir',
          label: t('Docker Data Path'),
          type: 'input',
          maxLength: 256,
          placeholder: t('Please input docker data path'),
          hidden: !this.isDocker,
          tip: t('The root dir in daemon.json.'),
        },
        // containerd
        {
          name: 'containerdVersion',
          label: t('Containerd Version'),
          type: 'select',
          options: this.getMetaVersion(this.props.context.containerdVersions),
          hidden: this.isDocker,
          required: true,
        },
        {
          name: 'containerdRootDir',
          label: t('Containerd Data Path'),
          type: 'input',
          placeholder: t('Please input containerd data path'),
          hidden: this.isDocker,
          tip: t('Root dir in config.toml'),
        },
      ],
      // 网络
      [
        {
          name: 'dnsDomain',
          label: t('DNS Domain'),
          type: 'input',
          placeholder: t('Please input dns domain'),
          required: true,
          rules: [
            {
              pattern: fqdn,
              message: t('The enter does not meet the fqdn specification!'),
              required: true,
            },
          ],
        },
        {
          name: 'workerNodeVip',
          label: t('WorkerNode Vip'),
          type: 'ip-input',
          validator: this.checkVip,
          tip: t(
            'Used for load balancing from worker nodes to multiple master nodes, all in one no need to set.'
          ),
        },
        {
          name: 'cniType',
          label: t('CNI Type'),
          type: 'select',
          required: true,
          options: networkPluginOption,
        },
        {
          name: 'calicoVersion',
          label: t('Calico Version'),
          type: 'select',
          required: true,
          options: this.getMetaVersion(this.props.context.calicoVersions),
          hidden: !this.isCalico,
        },
        {
          name: 'calicoMode',
          label: t('Calico Mode'),
          type: 'select',
          required: true,
          options: calicoModeOption,
          hidden: !this.isCalico,
        },
        {
          name: 'proxyMode',
          label: t('proxyMode'),
          type: 'radio',
          optionType: 'default',
          options: proxyModeOptions,
        },
        {
          name: 'IPManger',
          label: t('IPManger'),
          type: 'check',
          content: t('IPManger'),
          tip: t(
            'Calico IPAM provides additional IP allocation efficiency and flexibility, and it is recommended to enable it.'
          ),
        },
        {
          name: 'IPVersion',
          label: t('IP Version'),
          type: 'radio',
          optionType: 'default',
          options: IPVersionOptions,
        },
        {
          name: 'pod_network_underlay',
          label: t('Pod Network Underlay'),
          type: 'select',
          required: true,
          options: podNetworkUnderlayOptions,
          hidden: !this.isCalico,
          tip: podNetworkUnderlayOptions.find(
            (it) => it.value === pod_network_underlay
          )?.help,
          extra: t(
            'In dual-card network, calico will automatically select the network card that is not the default gateway'
          ),
        },
        {
          name: 'IPv4AutoDetection',
          label: t('IPv4 Autodetection'),
          type: 'input',
          required: true,
          hidden: !this.isCalico || pod_network_underlay === 'first-found',
          ...(underlayInputHelp
            ? {
                tip: underlayInputHelp,
              }
            : {}),
          validator: this.checkIpOrDomain,
        },
        {
          name: 'podIPv4CIDR',
          label: t('Pod V4 Cidr'),
          type: 'input',
          rules: [
            {
              pattern: cidrRegex({ exact: true }),
              message: t('The enter does not meet ipv4 cidr specification!'),
              required: true,
            },
          ],
          tip: t('Pod network must not overlap with any host network.'),
        },
        {
          name: 'serviceSubnet',
          label: t('IPv4 Service Subnet'),
          type: 'input',
          rules: [
            {
              pattern: cidrRegex({ exact: true }),
              message: t(
                'The enter does not meet the ipv4 cidr specification!'
              ),
              required: true,
            },
          ],
          tip: t('K8S service subnet'),
        },
        {
          name: 'podIPv6CIDR',
          label: t('Pod V6 Cidr'),
          type: 'input',
          rules: [
            {
              pattern: cidrRegex.v6({ exact: true }),
              message: t('The enter does not meet ipv6 cidr specification!'),
              required: true,
            },
          ],
          hidden: !this.isDualStack,
          tip: t('Pod network must not overlap with any host network.'),
        },
        {
          name: 'pod_network_underlay_v6',
          label: t('Pod V6 Network Underlay'),
          type: 'select',
          required: true,
          options: podNetworkUnderlayOptions,
          hidden: !this.isCalico || !this.isDualStack,
          tip: podNetworkUnderlayOptions.find(
            (it) => it.value === pod_network_underlay_v6
          )?.help,
        },
        {
          name: 'IPv6AutoDetection',
          label: t('IPv6 Autodetection'),
          type: 'input',
          required: true,
          hidden:
            !this.isCalico ||
            !this.isDualStack ||
            pod_network_underlay_v6 === 'first-found',
          ...(underlayInputHelpV6
            ? {
                tip:
                  pod_network_underlay_v6 === 'can-reach'
                    ? t('example: 3001:db0::1, baidu.com or or www.google.com')
                    : underlayInputHelpV6,
              }
            : {}),
          validator: this.checkIpOrDomainV6,
        },
        {
          name: 'serviceSubnetV6',
          label: t('IPv6 Service Subnet'),
          type: 'input',
          rules: [
            {
              pattern: cidrRegex.v6({ exact: true }),
              message: t(
                'The enter does not meet the ipv6 cidr specification!'
              ),
              required: true,
            },
          ],
          tip: t('K8S service v6 subnet'),
          hidden: !this.isDualStack,
        },
        {
          name: 'mtu',
          label: t('MTU'),
          type: 'input-number',
          min: 576,
          max: 1460,
          tip: t(
            'Configure the maximum transmission unit (MTU) for the Calico environment. It is recommended that the maximum transmission unit (MTU) is not greater than 1440, refer: "https://docs.projectcalico.org/networking/mtu"'
          ),
        },
      ],
      [
        {
          name: 'description',
          label: t('Description'),
          type: 'input',
          placeholder: t('Please input description!'),
          maxLength: 256,
        },
        // master 节点浮动ip，前端自己加 label，自己定 key
        {
          name: 'externalIP',
          label: t('External Access IP'),
          type: 'ip-port',
          tip: t('Set up a floating IP for end users to access.'),
          validator: this.checkIP,
        },
        {
          name: 'externalDomain',
          label: t('External Access Domain'),
          type: 'input',
          validator: (rule, value) => {
            if (!value) return Promise.resolve(true);

            if (isDomainPort(value)) {
              return Promise.resolve(true);
            } else {
              return Promise.reject(t('Please enter a legal domain'));
            }
          },
        },
        {
          name: 'backupPoint',
          label: t('Backup Space'),
          type: 'select',
          options: this.getBackupPointOptions,
          disabled: this.state.backupPointStatus !== 'loaded',
          validator: this.checkBackupPoint,
          onChange: (backupPoint) => this.updateContext({ backupPoint }),
          extra: this.backupPointExtra,
        },
        {
          name: 'labels',
          label: t('Labels'),
          type: 'array-input',
          itemComponent: KeyValueInput,
          validator: this.checkLabels,
        },
      ],
    ];
  }
}
