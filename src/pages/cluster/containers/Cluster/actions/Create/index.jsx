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
import { StepAction } from 'containers/Action';
import { get, omit, assign, filter } from 'lodash';
import { observer } from 'mobx-react';
import { computeAutoDetection } from 'resources/cluster';
import { formatNodesWithLabel } from 'resources/node';
import { rootStore } from 'stores';
import {
  arrayInputValue,
  arrayInput2Label,
  encodeProperty,
  versionCompare,
} from 'utils';
import { safeBtoa } from 'utils/base64';

import Cluster from './Cluster';
import Confirm from './Confirm';
import Node from './Node';
import Plugin from './Plugin';
import Preflight from './Preflight';
import Storage from './Storage';
// eslint-disable-next-line no-unused-vars
import styles from './index.less';

function previewResult(values, preview) {
  const { preflight: report, confirmation } = preview;
  const result = {
    values,
    report,
    plan: preview.status?.packagePlan || preview.packagePlan,
  };
  if (report.status === 'passed' || report.status === 'warning') {
    const digest = /^[a-f0-9]{64}$/;
    if (
      confirmation?.schemaVersion !== 'v1' ||
      !digest.test(confirmation.planDigest) ||
      !digest.test(confirmation.warningDigest)
    ) {
      return {
        values,
        error: t(
          'The server did not provide a valid preflight confirmation. Check the server version.'
        ),
      };
    }
    result.confirmation = confirmation;
  }
  return result;
}

class Create extends StepAction {
  static id = 'create';

  static title = t('Create Cluster');

  static path = '/cluster/create';

  static policy = 'clusters:create';

  static allowed() {
    return Promise.resolve(true);
  }

  get isCreateQuickly() {
    return true;
  }

  get listUrl() {
    return '/cluster';
  }

  get name() {
    return t('create cluster');
  }

  get className() {
    return 'cluster-create';
  }

  get hasPlugin() {
    return rootStore.hasPlugin;
  }

  get components() {
    return rootStore.components;
  }

  get steps() {
    return [
      {
        title: t('Node Config'),
        component: Node,
      },
      {
        title: t('Cluster Config'),
        component: Cluster,
      },
      {
        title: t('Storage Config'),
        component: Storage,
      },
      ...(this.hasPlugin
        ? [
            {
              title: t('Plugin Manage'),
              component: Plugin,
            },
          ]
        : []),
      {
        title: t('Confirm Config'),
        component: Confirm,
      },
    ];
  }

  init() {
    this.store = rootStore.clusterStore;
    this.templatesStore = rootStore.templatesStore;

    this.fetchTemplates();
  }

  async fetchTemplates() {
    const templates = await this.templatesStore.fetchListAll();
    this.updateData({ templates });
  }

  get successText() {
    return t('Cluster {name} is installing.', { name: this.instanceName });
  }

  get isConfirming() {
    return this.state.current === this.steps.length - 1;
  }

  get currentPreflight() {
    const { data, preflight } = this.state;
    return preflight?.values === data ? preflight : {};
  }

  get submitDisabled() {
    const { report, accepted } = this.currentPreflight;
    return (
      this.isSubmitting ||
      (report?.status !== 'passed' &&
        !(report?.status === 'warning' && accepted))
    );
  }

  componentDidUpdate(prevProps, prevState) {
    const { current, data } = this.state;
    if (this.isConfirming) {
      if (prevState.current !== current || prevState.data !== data) {
        this.loadPreflight();
      }
    } else {
      this.preflightRequest?.abort();
    }
  }

  componentWillUnmount() {
    this.preflightRequest?.abort();
  }

  loadPreflight = async () => {
    this.preflightRequest?.abort();
    const controller = new AbortController();
    this.preflightRequest = controller;
    const { data: values } = this.state;
    this.setState({ preflight: { values, loading: true } });
    try {
      const preview = await this.store.preflight(
        this.buildCluster(values),
        controller.signal
      );
      const report = preview?.preflight;
      if (!report?.nodes?.length || !report.status) {
        throw new Error(
          t('The server did not return a node preflight report.')
        );
      }
      if (!controller.signal.aborted) {
        this.setState({
          preflight: previewResult(values, preview),
        });
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        this.setState({
          preflight: {
            values,
            error:
              error?.data?.reason ||
              error?.reason ||
              error?.message ||
              t('Node preflight failed.'),
          },
        });
      }
    }
  };

  acceptPreflightWarnings = (event) => {
    const { checked: accepted } = event.target;
    this.setState(({ preflight }) => ({
      preflight: { ...preflight, accepted },
    }));
  };

  renderForms() {
    return (
      <>
        {this.isConfirming && (
          <Preflight
            result={this.currentPreflight}
            onRetry={this.loadPreflight}
            onAccept={this.acceptPreflightWarnings}
          />
        )}
        {super.renderForms()}
      </>
    );
  }

  getComponents = (values) => {
    const { plugins = {}, defaultStorage = '' } = values;
    const enabledComponents = [];
    get(values, 'storageTabs', []).forEach(({ name, formData }) => {
      (formData || []).forEach((item) => {
        if (item.enable) {
          const s = {
            name,
            config: assign(omit(item, 'enable'), {
              isDefaultSC: item.scName === defaultStorage,
            }),
          };

          const checkparams = ['mountOptions', 'monitors'];
          checkparams.forEach((_item) => {
            if (item?.[_item]?.length) {
              s.config[_item] = filter(item[_item], (val) => Boolean(val));
            }
          });

          enabledComponents.push(s);
        }
      });
    });

    Object.entries(get(plugins, 'forms', {})).forEach(([name, value]) => {
      const isEnabled = get(value, 'formData.enable');

      if (isEnabled) {
        const p = { name, config: omit(get(value, 'formData'), 'enable') };
        enabledComponents.push(p);
      }
    });

    enabledComponents.forEach((c) => {
      const item = this.components.find(({ name }) => name === c.name);
      c.version = item.version;
    });

    return encodeProperty(this.components, enabledComponents);
  };

  buildCluster = (values) => {
    const {
      /* step1: Node config */
      region,
      taints,
      clusterTemplate,
      /* step2: Cluster config */
      // image
      imageRegistry,
      kubernetesVersion,
      certSANs,
      etcdDataDir,
      kubeletDataDir,
      // externalCA
      externalCA,
      externalCaCert,
      externalCaKey,
      // container runtime
      containerRuntimeType,
      dockerRootDir,
      dockerVersion,
      containerdRootDir,
      containerdVersion,
      backupPoint,
      // network
      dnsDomain,
      workerNodeVip,
      IPManger,
      IPVersion,
      calicoMode,
      cniType,
      calicoVersion,
      proxyMode,
      podIPv4CIDR,
      podIPv6CIDR,
      serviceSubnet,
      serviceSubnetV6,
      mtu,
      // cluster
      name,
      description,
      externalIP,
      externalDomain,
      labels,
    } = values;

    const isAfter24 = versionCompare('v1.24.0', kubernetesVersion) <= 0;
    const nodeValues = isAfter24
      ? {
          ...values,
          taints: taints.map((item) => ({
            ...item,
            value: {
              ...item.value,
              key: 'node-role.kubernetes.io/control-plane',
            },
          })),
        }
      : values;
    const nodes = formatNodesWithLabel(nodeValues);

    const isIPv4 = IPVersion === 'IPv4';
    const servicesCidr = isIPv4
      ? [serviceSubnet]
      : [serviceSubnet, serviceSubnetV6];
    const podCidr = isIPv4 ? [podIPv4CIDR] : [podIPv4CIDR, podIPv6CIDR];

    const { IPv4AutoDetection, IPv6AutoDetection } =
      computeAutoDetection(values);

    const externalIPLabel = externalIP.ip
      ? { 'kubeclipper.io/externalIP': externalIP.ip }
      : {};

    const externalPortLabel = externalIP.port
      ? { 'kubeclipper.io/externalPort': String(externalIP.port) }
      : {};

    const [domain, domainPort] = (externalDomain || '').split(':');
    const externalDomainlabel = domain
      ? { 'kubeclipper.io/externalDomain': domain }
      : {};

    const externalDomainPortlabel = domainPort
      ? { 'kubeclipper.io/externalDomainPort': domainPort }
      : {};

    return {
      kind: 'Cluster',
      apiVersion: 'core.kubeclipper.io/v1',
      metadata: {
        name,
        labels: {
          'topology.kubeclipper.io/region': region,
          'kubeclipper.io/backupPoint': backupPoint,
          ...externalIPLabel,
          ...externalPortLabel,
          ...externalDomainlabel,
          ...externalDomainPortlabel,
          ...arrayInput2Label(labels),
        },
        annotations: {
          'kubeclipper.io/description': description,
          ...(clusterTemplate
            ? { 'kubeclipper.io/templateRef': clusterTemplate }
            : {}),
        },
      },
      provider: {
        name: 'kubeadm',
      },
      certSANs: arrayInputValue(certSANs),
      externalCaCert: externalCA ? safeBtoa(externalCaCert) : '',
      externalCaKey: externalCA ? safeBtoa(externalCaKey) : '',
      masters: nodes.master,
      workers: nodes.worker || [],
      imageRegistry,
      kubernetesVersion,
      containerRuntime: {
        type: containerRuntimeType,
        ...(containerRuntimeType === 'docker'
          ? {
              version: dockerVersion,
              rootDir: dockerRootDir,
            }
          : {
              version: containerdVersion,
              rootDir: containerdRootDir,
            }),
      },
      networking: {
        ipFamily: IPVersion,
        services: {
          cidrBlocks: servicesCidr,
        },
        dnsDomain,
        pods: {
          cidrBlocks: podCidr,
        },
        workerNodeVip,
        proxyMode,
      },
      kubeProxy: {},
      etcd: {
        dataDir: etcdDataDir,
      },
      kubelet: {
        rootDir: kubeletDataDir,
      },
      cni: {
        type: cniType,
        version: calicoVersion,
        calico: {
          IPv4AutoDetection,
          IPv6AutoDetection,
          mode: calicoMode,
          IPManger,
          mtu,
        },
      },
      addons: this.getComponents(values),
    };
  };

  onSubmit = async (values) => {
    const { accepted = false, confirmation } = this.currentPreflight;
    const { data } = this.state;
    try {
      return await this.store.createWithPreflight(
        this.buildCluster(values),
        accepted,
        confirmation
      );
    } catch (error) {
      if (
        error?.data?.preflight &&
        this.isConfirming &&
        data === this.state.data &&
        confirmation === this.currentPreflight.confirmation
      ) {
        this.setState({ preflight: previewResult(data, error.data) });
        error.reason =
          error.data.code === 409 || error.status === 409
            ? t('The installation plan or warnings changed. Review the new preview.')
            : t('Cluster creation was blocked by node preflight.');
      }
      throw error;
    }
  };
}

export default observer(Create);
