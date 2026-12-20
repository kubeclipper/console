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

import ClusterStore from './cluster';

jest.mock('utils/object.mapper', () => ({}));

afterEach(() => {
  delete global.request;
});

it.each([true, false])(
  'binds creation to its preview (accept=%s)',
  async (accept) => {
    global.request = { post: jest.fn().mockResolvedValue({}) };
    const store = new ClusterStore();
    const token = {
      schemaVersion: 'v1',
      planDigest: 'a'.repeat(64),
      warningDigest: 'b'.repeat(64),
    };
    const data = { name: 'demo' };
    await store.createWithPreflight(data, accept, token);
    expect(request.post).toHaveBeenCalledWith(
      store.getListUrl() + (accept ? '?acceptPreflightWarnings=true' : ''),
      data,
      {
        headers: {
          'X-KC-Preflight-Confirmation': `v1:${token.planDigest}:${token.warningDigest}`,
        },
      }
    );
  }
);
