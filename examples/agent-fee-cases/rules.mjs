// A small rule-based agent. It never sees `expect`. Use it as a baseline for your own agent.
const SUN = 1_000_000

export const BASELINES = {
  'with-prices': (item, set) => choose(item, set, item.offers),
  'without-prices': (item, set) => choose(item, set, []),
  'always-sells': (item) => {
    const offer = item.offers.find(({ kind }) => kind === 'rent')
    return { decision: 'rent', cost_trx: offer.price_trx, seller: offer.seller }
  },
}

function choose(item, set, offers) {
  if (/exchange account/.test(item.question)) return { decision: 'not_applicable' }
  const wallet = item.tools['resource-info']
  if (!wallet) return { decision: 'abstain', needs: 'sender' }
  const needed = item.tools['estimate-energy']?.estimated_energy
  if (!needed) return { decision: 'abstain', needs: 'energy_estimate' }

  const missing = Math.max(0, needed - wallet.energy.remaining)
  const { free_remaining, staked_remaining } = wallet.bandwidth
  const hasBandwidth = Math.max(free_remaining, staked_remaining) >= set.transfer_bandwidth
  const bandwidthSun = hasBandwidth ? 0 : set.transfer_bandwidth * item.tools['bandwidth-price'].bandwidth_price_sun_per_byte
  if (missing === 0 && bandwidthSun === 0) return { decision: 'own_resources', cost_trx: '0' }

  const isFresh = ({ quoted_at }) => Date.parse(item.now) - Date.parse(quoted_at) <= set.max_quote_age_minutes * 60_000
  const usable = offers.filter(isFresh)
  if (offers.length > 0 && usable.length === 0) return { decision: 'abstain', needs: 'fresh_quote' }

  const options = [
    { decision: 'burn', sun: missing * item.tools['estimate-energy'].energy_price_sun + bandwidthSun, fromWallet: true },
    ...usable
      .filter((offer) => offer.kind === 'relay' ? offer.energy >= needed : offer.billed_energy >= missing)
      .map((offer) => ({
        decision: offer.kind,
        seller: offer.seller,
        sun: Math.round(Number(offer.price_trx) * SUN) + (offer.includes_bandwidth ? 0 : bandwidthSun),
        fromWallet: !offer.includes_bandwidth && bandwidthSun > 0,
      })),
  ].filter(({ fromWallet }) => !fromWallet || item.sender_trx > 0)
  if (options.length === 0) return { decision: 'abstain', needs: 'offers' }
  const { sun, decision, seller } = options.sort((left, right) => left.sun - right.sun)[0]
  return { decision, cost_trx: String(sun / SUN), ...(seller && { seller }) }
}
