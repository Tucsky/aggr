import Exchange from '../exchange'

// HIP-3 builder-deployed perp dexes to list alongside native perps
// their coins are namespaced by dex (xyz:NVDA)
const HIP3_DEXES = ['xyz']

export default class HYPERLIQUID extends Exchange {
  id = 'HYPERLIQUID'
  protected endpoints: { [id: string]: any } = {
    PRODUCTS: [null, ...HIP3_DEXES].map(dex => ({
      url: 'https://api.hyperliquid.xyz/info',
      method: 'POST',
      data: JSON.stringify(dex ? { type: 'meta', dex } : { type: 'meta' }),
      proxy: false
    }))
  }

  async getUrl() {
    return 'wss://api.hyperliquid.xyz/ws'
  }

  validateProducts(data) {
    // refetch products cached with another set of dexes
    return !!data.dexes && data.dexes.join() === HIP3_DEXES.join()
  }

  formatProducts(response) {
    const products = []

    for (const meta of Array.isArray(response) ? response : [response]) {
      if (meta && meta.universe) {
        for (const product of meta.universe) {
          products.push(product.name)
        }
      }
    }

    return {
      products,
      dexes: HIP3_DEXES
    }
  }

  /**
   * Sub
   * @param {WebSocket} api
   * @param {string} pair
   */
  async subscribe(api, pair) {
    if (!(await super.subscribe(api, pair))) {
      return
    }

    if (!api.ignoreWelcomeMessage) {
      api.ignoreWelcomeMessage = {}
    }

    // the first trades message after subscribing replays the 30 latest trades
    api.ignoreWelcomeMessage[pair] = true

    api.send(
      JSON.stringify({
        method: 'subscribe',
        subscription: {
          type: 'trades',
          coin: pair
        }
      })
    )

    return true
  }

  /**
   * Sub
   * @param {WebSocket} api
   * @param {string} pair
   */
  async unsubscribe(api, pair) {
    if (!(await super.unsubscribe(api, pair))) {
      return
    }

    if (api.ignoreWelcomeMessage) {
      delete api.ignoreWelcomeMessage[pair]
    }

    api.send(
      JSON.stringify({
        method: 'unsubscribe',
        subscription: {
          type: 'trades',
          coin: pair
        }
      })
    )

    return true
  }

  onMessage(event, api) {
    const json = JSON.parse(event.data)

    if (json && json.channel === 'trades' && json.data.length) {
      const pair = json.data[0].coin

      if (api.ignoreWelcomeMessage && api.ignoreWelcomeMessage[pair]) {
        delete api.ignoreWelcomeMessage[pair]
        return
      }

      return this.emitTrades(
        api.id,
        json.data.map(t => this.formatResponse(t))
      )
    }
  }

  formatResponse(t) {
    return {
      exchange: this.id,
      pair: t.coin,
      timestamp: +new Date(t.time),
      price: +t.px,
      size: +t.sz,
      side: t.side === 'B' ? 'buy' : 'sell'
    }
  }
}
