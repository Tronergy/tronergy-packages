import type { ApiPromise } from '../core/api-promise.js'
import { type PageParams, type PagePromise, readPages } from '../core/page.js'
import type { RequestOptions, Transport } from '../core/transport.js'
import * as api from '../generated/sdk.gen.js'
import type { ApiKey, ApiKeyList } from '../generated/types.gen.js'

/** New keys are created in the dashboard. */
export class Keys {
  readonly #transport: Transport

  constructor(transport: Transport) {
    this.#transport = transport
  }

  /** The secret of a key is never listed. */
  list(params: PageParams = {}, options: RequestOptions = {}): PagePromise<ApiKey, ApiKeyList> {
    return readPages(
      params,
      (page = params.page) =>
        this.#transport.call({ repeatable: true }, options, (call) =>
          api.listApiKeys({ ...call, query: { ...params, page } }),
        ),
      ({ items }) => items,
    )
  }

  /** The key stops working immediately, also when it is the one you are calling with. */
  revoke(id: string, options: RequestOptions = {}): ApiPromise<void> {
    return this.#transport.call(
      { repeatable: false },
      options,
      (call) => api.revokeApiKey({ ...call, query: { id } }),
      () => undefined,
    )
  }
}
