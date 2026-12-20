import { LinkAction } from 'containers/Action';
import { setLocalStorageItem } from 'utils/localStorage';
import cookie from 'utils/cookie';

export default class LinkLog extends LinkAction {
  static allowed() {
    const { env: { ADD_WORKLOAD = '' } = {} } = process.env;
    const module = 'clusters';
    return Promise.resolve(
      ADD_WORKLOAD &&
        (globals.hasPermission({ module, action: 'access' }) ||
          globals.hasPermission({ module, action: 'edit' }))
    );
  }

  static title = t('WorkLoad');

  static path(item) {
    setLocalStorageItem('isNewEcs', false);
    cookie.setItem('region_id', item.name);
    return `/kube/node/nodes`;
  }
}
