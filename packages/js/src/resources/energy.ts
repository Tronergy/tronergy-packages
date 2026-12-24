import { withCheckedAddress } from '../address.js'
import type { ApiPromise } from '../core/api-promise.js'
import type { OrderOptions, RequestOptions } from '../core/transport.js'
import type { Estimate, ExecuteResult } from '../generated/types.gen.js'
import type { Relays } from './relays.js'

const RENTAL_SECONDS = 3600

export interface EnergyRental {
  /** The address that gets the energy. */
  address: string
  energy: number
}

export class Energy {
  readonly #relays: Relays

  constructor(relays: Relays) {
    this.#relays = relays
  }

  /** What this rental costs. Free. Pass its `quoteId` to `rent` within about 30 seconds to pay at most this price. */
  estimate(rental: EnergyRental, options: RequestOptions = {}): ApiPromise<Estimate> {
    return withCheckedAddress(rental.address, () =>
      this.#relays.estimate({ mode: 'delegate_energy', payload: rentalPayload(rental) }, options),
    )
  }

  /**
   * Rents energy for 1 hour. Spends real TRX from your balance. Energy only, bandwidth is not covered.
   * The energy is there when `operations.wait` returns.
   */
  rent(
    { quoteId, ...rental }: EnergyRental & { quoteId?: string | undefined },
    options: OrderOptions = {},
  ): ApiPromise<ExecuteResult> {
    return withCheckedAddress(rental.address, () =>
      this.#relays.submit({ mode: 'delegate_energy', payload: rentalPayload(rental), quoteId }, options),
    )
  }
}

function rentalPayload({ address, energy }: EnergyRental) {
  return { target_address: address, energy_amount: energy, duration_seconds: RENTAL_SECONDS }
}
