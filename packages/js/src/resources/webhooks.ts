import type { ApiPromise } from '../core/api-promise.js'
import { type PagePromise, readPages } from '../core/page.js'
import type { RequestOptions, Transport } from '../core/transport.js'
import * as api from '../generated/sdk.gen.js'
import type {
  CreateWebhookEndpointRequest,
  ListWebhookDeliveriesData,
  UpdateWebhookEndpointRequest,
  WebhookDelivery,
  WebhookDeliveryList,
  WebhookEndpoint,
  WebhookEndpointWithSecret,
} from '../generated/types.gen.js'
import { verifyWebhook } from '../webhook-signature.js'

const READ = { repeatable: true }
const CHANGE = { repeatable: false }

export type ListDeliveriesParams = NonNullable<ListWebhookDeliveriesData['query']>

export class Webhooks {
  readonly #transport: Transport

  constructor(transport: Transport) {
    this.#transport = transport
  }

  /** The same as the exported function `verifyWebhook`. Sends no request and needs no API key. */
  readonly verify: typeof verifyWebhook = verifyWebhook

  list(options: RequestOptions = {}): ApiPromise<WebhookEndpoint[]> {
    return this.#transport.call(READ, options, api.listWebhookEndpoints, ({ items }) => items)
  }

  /** Save `secret` from the answer, it is shown once. Leave out `events` to get all of them. */
  create(request: CreateWebhookEndpointRequest, options: RequestOptions = {}): ApiPromise<WebhookEndpointWithSecret> {
    return this.#transport.call(CHANGE, options, (call) => api.createWebhookEndpoint({ ...call, body: request }))
  }

  /** Changes only the fields you send. */
  update(id: string, changes: UpdateWebhookEndpointRequest, options: RequestOptions = {}): ApiPromise<WebhookEndpoint> {
    return this.#transport.call(
      CHANGE,
      options,
      (call) => api.updateWebhookEndpoint({ ...call, path: { id }, body: changes }),
      ({ endpoint }) => endpoint,
    )
  }

  delete(id: string, options: RequestOptions = {}): ApiPromise<void> {
    return this.#transport.call(
      CHANGE,
      options,
      (call) => api.deleteWebhookEndpoint({ ...call, path: { id } }),
      () => undefined,
    )
  }

  /** Returns the new secret once. For 24 hours requests are signed with the old and the new secret. */
  rotateSecret(id: string, options: RequestOptions = {}): ApiPromise<WebhookEndpointWithSecret> {
    return this.#transport.call(CHANGE, options, (call) => api.rotateWebhookSecret({ ...call, path: { id } }))
  }

  /** Sends a `webhook.test` event now and returns what your server answered. */
  test(id: string, options: RequestOptions = {}): ApiPromise<WebhookDelivery> {
    return this.#transport.call(
      CHANGE,
      options,
      (call) => api.testWebhookEndpoint({ ...call, path: { id } }),
      ({ delivery }) => delivery,
    )
  }

  /** The delivery log, newest first. */
  deliveries(
    params: ListDeliveriesParams = {},
    options: RequestOptions = {},
  ): PagePromise<WebhookDelivery, WebhookDeliveryList> {
    return readPages(
      params,
      (page = params.page) =>
        this.#transport.call(READ, options, (call) =>
          api.listWebhookDeliveries({ ...call, query: { ...params, page } }),
        ),
      ({ items }) => items,
    )
  }

  /** Sends one event again. */
  redeliver(deliveryId: string, options: RequestOptions = {}): ApiPromise<WebhookDelivery> {
    return this.#transport.call(
      CHANGE,
      options,
      (call) => api.redeliverWebhook({ ...call, path: { id: deliveryId } }),
      ({ delivery }) => delivery,
    )
  }
}
