import { ProductsData, ProductsStorage } from '@/types/types'
import { EventEmitter } from 'eventemitter3'
import { dispatchAsync } from './helpers/com'
import { randomString, sleep } from './helpers/utils'
import settings from './settings'
export interface Api extends WebSocket {
  _id: string
  _pending: string[]
  _connected: string[]
  _timestamp: number
  _reconnecting: boolean
  _wasOpened?: boolean
  _originalUrl?: string
  _url?: string
  _errored?: boolean
  _reconnectTimeout?: number
}

interface ApiEventError extends Event {
  target: Api
}

type ExchangeEndpoint =
  | string
  | {
      url: string
      method: string
      data: string
      proxy?: boolean
    }

type ApiStateChangeResolver = {
  promise?: Promise<Api | void>
  resolver?: (success: boolean) => void
}

class Exchange extends EventEmitter {
  public id: string
  public pairs: string[] = []
  public products: string[] = null
  protected delayBetweenMessages: number
  protected maxConnectionsPerApi: number
  protected endpoints: { [id: string]: ExchangeEndpoint | ExchangeEndpoint[] }

  /**
   * ping timers
   */
  keepAliveIntervals: { [apiId: string]: number } = {}

  /**
   * active websocket apis
   */
  apis: Api[] = []

  /**
   * promises of ws. opens
   */
  connecting: { [url: string]: ApiStateChangeResolver } = {}

  /**
   * promises of ws. closes
   */
  disconnecting: { [url: string]: ApiStateChangeResolver } = {}

  /**
   * Operations timeout delay by operationId
   */
  scheduledOperations: { [operationId: string]: number } = {}

  /**
   * Operation timeout delay by operationId
   */
  scheduledOperationsDelays: { [operationId: string]: number } = {}

  /**
   * Clear reconnection delay timeout by apiUrl
   */
  clearReconnectionDelayTimeout: { [apiUrl: string]: number } = {}

  /*
    Number of messages received since start
  */
  count = 0

  constructor() {
    super()
  }

  get requiresProducts() {
    return !this.products && this.endpoints.PRODUCTS
  }

  /**
   * Get exchange equivalent for a given pair
   * @param {string} pair
   */
  isMatching(pair) {
    if (!this.products || !this.products.length) {
      console.debug(
        `[${this.id}.isMatching] couldn't match ${pair}, exchange has no products`
      )
      return false
    }

    if (this.products.indexOf(pair) === -1) {
      console.debug(`[${this.id}.isMatching] couldn't match ${pair}`)

      return false
    }

    return true
  }

  /**
   * Get exchange ws url
   */
  /* eslint-disable @typescript-eslint/no-unused-vars */
  getUrl(pair: string): Promise<string> {
    throw new Error('Not implemented')
  }

  /**
   * Link exchange to a pair
   * @param {*} pair
   * @param {Boolean} hadError
   * @returns {Promise<WebSocket>}
   */
  async link(pair: string, hadError?: boolean) {
    pair = pair.replace(/[^:]*:/, '')

    if (!this.isMatching(pair)) {
      return Promise.reject(`${this.id} couldn't match with ${pair}`)
    }

    console.debug(`[${this.id}.link] linking ${pair}`)

    return this.resolveApi(pair, hadError)
  }

  async resolveApi(pair: string, hadError?: boolean) {
    const originalUrl = await this.getUrl(pair)

    let url
    if (settings.wsProxyUrl && hadError) {
      url = settings.wsProxyUrl + originalUrl
    } else {
      url = originalUrl
    }

    let api = this.getActiveApiByUrl(url)

    if (!api) {
      api = this.createWs(url, pair)
    }

    api._originalUrl = originalUrl

    if (api._pending.indexOf(pair) !== -1) {
      console.warn(
        `[${this.id}.resolveApi] ${pair}'s api is already connecting to ${pair}`
      )
      return
    }

    if (api._connected.indexOf(pair) !== -1) {
      console.warn(
        `[${this.id}.resolveApi] ${pair}'s api is already connected to ${pair}`
      )
      return
    }

    api._pending.push(pair)

    if (api.readyState === WebSocket.OPEN) {
      const timeoutId = 'subscribe-' + api._id
      clearTimeout(this.scheduledOperations[timeoutId])
      this.scheduledOperations[timeoutId] = setTimeout(() => {
        delete this.scheduledOperations[timeoutId]
        this.subscribePendingPairs(api)
      }, 1000)
    }

    return api
  }

  createWs(url: string, pair: string) {
    const api = new WebSocket(url) as Api
    api._id = randomString()
    api._url = url
    api._reconnecting = false

    console.debug(
      `[${this.id}] initiate new ws connection ${url} (${api._id}) for pair ${pair}`
    )

    api.binaryType = 'arraybuffer'

    api._connected = []
    api._pending = []

    this.apis.push(api)

    api.onmessage = event => {
      this.count++

      if (this.onMessage(event, api) === true) {
        api._timestamp = Date.now()
      }
    }

    api.onopen = event => {
      api._wasOpened = true

      if (typeof this.scheduledOperationsDelays[url] !== 'undefined') {
        if (this.clearReconnectionDelayTimeout[url]) {
          clearTimeout(this.clearReconnectionDelayTimeout[url])
        }

        this.clearReconnectionDelayTimeout[url] = setTimeout(() => {
          delete this.clearReconnectionDelayTimeout[url]
          console.debug(
            `[${this.id}.createWs] clear reconnection delay (${url})`
          )
          delete this.scheduledOperationsDelays[url]

          api._reconnecting = false
        }, 10000)
      }

      this.markLoadingAsCompleted(this.connecting, api._id, true)

      this.subscribePendingPairs(api)

      this.onOpen(event, api._connected)
    }

    api.onclose = async event => {
      if (this.clearReconnectionDelayTimeout[url]) {
        clearTimeout(this.clearReconnectionDelayTimeout[url])
        delete this.clearReconnectionDelayTimeout[url]
      }

      const subscribeTimeoutId = 'subscribe-' + api._id
      if (this.scheduledOperations[subscribeTimeoutId]) {
        clearTimeout(this.scheduledOperations[subscribeTimeoutId])
        delete this.scheduledOperations[subscribeTimeoutId]
      }

      this.markLoadingAsCompleted(this.connecting, api._id, false)

      this.onClose(event, api._connected)
      const wasDisconnecting = Boolean(this.disconnecting[api._id])
      // resolve disconnecting (as success)
      this.markLoadingAsCompleted(this.disconnecting, api._id, true)

      const pairsToReconnect = [...api._pending, ...api._connected]
      if (pairsToReconnect.length) {
        console.error(
          `[${
            this.id
          }] connection closed unexpectedly, schedule reconnection (${pairsToReconnect.join(
            ','
          )})`
        )

        if (api._reconnectTimeout) {
          clearTimeout(api._reconnectTimeout)
        }

        api._reconnectTimeout = setTimeout(() => {
          delete api._reconnectTimeout
          this.reconnectApi(api)
        }, this.getTimeoutDelay(url)) as unknown as number
      } else if (!wasDisconnecting) {
        this.removeWs(api)
      }
    }

    api.onerror = (event: ApiEventError) => {
      api._errored = true
      console.debug(
        `[${this.id}.onError] ${event.target._connected.join(
          ','
        )}'s api errored`,
        event
      )
      this.onError(event)
    }

    this.connecting[api._id] = {}

    this.connecting[api._id].promise = new Promise<Api>((resolve, reject) => {
      this.connecting[api._id].resolver = success => {
        if (success) {
          this.onApiCreated(api)

          resolve(api)
        } else {
          reject()
        }
      }
    })
    this.connecting[api._id].promise.catch(() => null)

    return api
  }

  async subscribePendingPairs(api) {
    console.debug(
      `[${this.id}.subscribePendingPairs] subscribe to ${
        api._pending.length
      } pairs of api ${api.url} (${api._pending.join(', ')})`
    )

    const pairsToConnect = api._pending.slice()

    for (const pair of pairsToConnect) {
      await this.subscribe(api, pair)
    }
  }

  /**
   * Unlink a pair
   * @param {string} pair
   * @returns {Promise<void>}
   */
  async unlink(pair) {
    pair = pair.replace(/[^:]*:/, '')

    const api = this.getActiveApiByPair(pair)

    if (!api) {
      return
    }

    if (api._connected.indexOf(pair) === -1) {
      const pendingIndex = api._pending.indexOf(pair)

      if (pendingIndex !== -1) {
        console.debug(
          `[${this.id}.unlink] remove "${pair}" from ${api._id}'s pending pairs`
        )
        api._pending.splice(pendingIndex, 1)
      } else {
        console.debug(
          `[${this.id}.unlink] "${pair}" does not exist on exchange ${this.id} (resolved immediately)`
        )
      }

      return
    }

    console.debug(`[${this.id}.unlink] unlinking ${pair}`)

    await this.unsubscribe(api, pair)

    if (!api._connected.length && !api._pending.length) {
      console.debug(
        `[${this.id}.unlink] ${pair}'s api is now empty (trigger close api)`
      )
      return this.removeWs(api)
    } else {
      return
    }
  }

  /**
   * Get active websocket api by pair
   * @param {string} pair
   * @returns {Api}
   */
  getActiveApiByPair(pair) {
    for (let i = 0; i < this.apis.length; i++) {
      if (
        this.apis[i]._connected.indexOf(pair) !== -1 ||
        this.apis[i]._pending.indexOf(pair) !== -1
      ) {
        return this.apis[i]
      }
    }
  }

  /**
   * Get active websocket api by url
   * @param {string} url
   * @returns {Api}
   */
  getActiveApiByUrl(url): Api {
    for (let i = 0; i < this.apis.length; i++) {
      if (
        this.apis[i].readyState < 2 &&
        (this.apis[i]._url || this.apis[i]._originalUrl) === url &&
        (!this.maxConnectionsPerApi ||
          this.apis[i]._connected.length + this.apis[i]._pending.length <
            this.maxConnectionsPerApi)
      ) {
        return this.apis[i]
      }
    }
  }

  /**
   * Close websocket api
   * @param {Api} api
   * @returns {Promise<void>}
   */
  removeWs(api: Api) {
    if (api._reconnectTimeout) {
      clearTimeout(api._reconnectTimeout)
      delete api._reconnectTimeout
    }

    const subscribeTimeoutId = 'subscribe-' + api._id
    if (this.scheduledOperations[subscribeTimeoutId]) {
      clearTimeout(this.scheduledOperations[subscribeTimeoutId])
      delete this.scheduledOperations[subscribeTimeoutId]
    }

    if (this.apis.indexOf(api) === -1) {
      return Promise.resolve()
    }

    let promiseOfClose

    if (api.readyState !== WebSocket.CLOSED) {
      if (this.disconnecting[api._id] && this.disconnecting[api._id].promise) {
        return this.disconnecting[api._id].promise
      }

      if (api._connected.length) {
        throw new Error(`Cannot unbind api that still has pairs linked to it`)
      }

      console.debug(`[${this.id}.removeWs] close api ${api.url}`)

      this.disconnecting[api._id] = {}

      this.disconnecting[api._id].promise = new Promise<void>(
        (resolve, reject) => {
          if (api.readyState < WebSocket.CLOSING) {
            api.close()
          }

          this.disconnecting[api._id].resolver = success =>
            success ? resolve() : reject()
        }
      )

      promiseOfClose = this.disconnecting[api._id].promise
    } else {
      promiseOfClose = Promise.resolve()
    }

    return promiseOfClose.then(() => {
      const index = this.apis.indexOf(api)

      if (index !== -1) {
        console.debug(`[${this.id}] remove api ${api.url}`)
        this.apis.splice(index, 1)
        this.onApiRemoved(api)
      }
    })
  }

  /**
   * Reconnect api
   * @param {Api} api
   * @returns true if has attempted a reconnection
   */
  reconnectApi(api: Api): boolean {
    if (this.apis.indexOf(api) === -1 || api._reconnecting) {
      console.debug(
        `[${this.id}.reconnectApi] reconnect api prevented because api doesn't exist anymore or is already reconnecting (url: ${api.url})`
      )
      return false
    }

    if (api._reconnectTimeout) {
      clearTimeout(api._reconnectTimeout)
      delete api._reconnectTimeout
    }

    api._reconnecting = true

    console.debug(
      `[${this.id}.reconnectApi] reconnect api (url: ${
        api.url
      }, _connected: ${api._connected.join(
        ', '
      )}, _pending: ${api._pending.join(', ')}, readyState: ${api.readyState})`
    )

    const connectedPairs = api._connected.slice()
    const pendingPairs = api._pending.slice()
    const pairsToReconnect = [
      ...pendingPairs,
      ...connectedPairs.filter(pair => pendingPairs.indexOf(pair) === -1)
    ]

    if (!pairsToReconnect.length) {
      this.removeWs(api)
      return false
    }

    this.detachAndReconnectApi(api, connectedPairs, pairsToReconnect)

    return true
  }

  async detachAndReconnectApi(
    api: Api,
    connectedPairs: string[],
    pairsToReconnect: string[]
  ) {
    api._pending.splice(0, api._pending.length)

    for (const pair of connectedPairs) {
      await this.unsubscribe(api, pair)
    }

    await this.removeWs(api)

    await sleep(500)

    for (const pair of pairsToReconnect) {
      try {
        await this.link(this.id + ':' + pair, api._errored)
      } catch (error) {
        console.error(error)
      }
    }
  }

  /**
   * Reconnect pairs
   * @param {string[]} pairs (local)
   * @param {Boolean} hadError
   * @returns {Promise<any>}
   */
  async reconnectPairs(pairs, hadError?: boolean) {
    const pairsToReconnect = pairs.slice(0, pairs.length)

    console.info(
      `[${this.id}.reconnectPairs] reconnect pairs ${pairsToReconnect.join(
        ','
      )}`
    )

    for (const pair of pairsToReconnect) {
      console.debug(
        `[${this.id}.reconnectPairs] unlinking market ${this.id + ':' + pair}`
      )
      await this.unlink(this.id + ':' + pair)
    }

    await new Promise(resolve => setTimeout(resolve, 500))

    for (const pair of pairsToReconnect) {
      console.debug(
        `[${this.id}.reconnectPairs] linking market ${this.id + ':' + pair}`
      )
      await this.link(this.id + ':' + pair, hadError)
    }
  }

  /**
   * Inject formatted products into exchange model
   * @param productsData
   * @returns {boolean} true if success, false if invalid, null if no product
   */
  setProducts(productsData: ProductsData): boolean {
    if (!productsData) {
      console.debug(`[${this.id}] set products with no data (setting null)`)
      // worker will ask for products next time the market connect
      this.products = null
      return null
    }

    if (!this.validateProducts(productsData)) {
      this.products = null
      return false
    }

    if (
      typeof productsData === 'object' &&
      Object.prototype.hasOwnProperty.call(productsData, 'products')
    ) {
      console.debug(`[${this.id}] set products (products data)`)
      for (const key in productsData) {
        this[key] = productsData[key]
      }
    } else if (Array.isArray(productsData)) {
      console.debug(`[${this.id}] set products (array of markets)`)
      this.products = productsData
    }

    return true
  }

  async getProducts(forceFetch?: boolean): Promise<any> {
    console.debug(
      `[${this.id}] request product ${forceFetch ? '(force fetching)' : ''}`
    )

    if (!this.endpoints.PRODUCTS) {
      return this.products
    }

    // ask client for exchange's products
    // will either retrieve stored or fetch new
    // fetched product will be sent back to worker for formatting then back to client
    const storage = (await dispatchAsync({
      op: 'getExchangeProducts',
      data: {
        exchangeId: this.id,
        endpoints: this.endpoints.PRODUCTS,
        forceFetch: forceFetch
      }
    })) as ProductsStorage

    if (this.setProducts(storage.data) === false) {
      return this.getProducts(true)
    }

    return storage.data
  }

  /**
   * Fire when a new websocket connection opened
   * @param {Event} event
   * @param {string[]} pairs pairs attached to ws at opening
   */
  onOpen(event, pairs) {
    console.debug(`[${this.id}.onOpen] ${pairs.join(',')}'s api connected`)

    this.emit('open', event)
  }

  /**
   * Fire when a new websocket connection is created
   * @param {Api} api WebSocket instance
   */
  onApiCreated(api) {
    // should be overrided by exchange class
  }

  /**
   * Fire when a new websocket connection has been removed
   * @param {Api} api WebSocket instance
   */
  onApiRemoved(api) {
    // should be overrided by exchange class
  }

  /**
   * Fire when a new websocket connection received something
   * @param {Event} event
   * @param {Api} api WebSocket instance
   */
  onMessage(event, api): boolean {
    throw new Error('Not implemented')
  }

  /**
   * Fire when a new websocket connection reported an error
   * @param {ApiEventError} event
   * @param {string[]} pairs
   */
  onError(event: ApiEventError) {
    this.emit('error', event)
  }

  /**
   * Fire when a new websocket connection closed
   * @param {Event} event
   * @param {string[]} pairs
   */
  onClose(event, pairs) {
    console.debug(`[${this.id}] ${pairs.join(',')}'s api closed`)
    this.emit('close', event)
  }

  /**
   *
   * @param {any} data products from HTTP response
   */
  formatProducts(data) {
    // should be overrided by exchange class

    return data
  }

  validateProducts(data) {
    // should be overrided by exchange class

    return true
  }

  /**
   * Sub
   * @param {Api} api
   * @param {string} pair
   */
  async subscribe(api, pair) {
    if (api.readyState !== WebSocket.OPEN) {
      // webSocket is in CONNECTING, CLOSING or CLOSED state
      return false
    }

    if (!this.markPairAsConnected(api, pair)) {
      // pair is already attached
      return false
    }

    this.emit('subscribed', pair, api.url)

    if (this.delayBetweenMessages) {
      await sleep(this.delayBetweenMessages * this.apis.length)
    }

    return api.readyState === WebSocket.OPEN
  }

  /**
   * Unsub
   * @param {Api} api
   * @param {string} pair
   */
  async unsubscribe(api, pair) {
    if (!this.markPairAsDisconnected(api, pair)) {
      // pair is already detached
      return false
    }

    this.emit('unsubscribed', pair, api._id)

    if (api.readyState !== WebSocket.OPEN) {
      // webSocket is in CLOSING or CLOSED state
      return false
    }

    if (this.delayBetweenMessages) {
      await sleep(this.delayBetweenMessages * this.apis.length)
    }

    return api.readyState === WebSocket.OPEN
  }

  /**
   * Emit trade to server
   * @param {string} source api id
   * @param {Trade[]} trades
   */
  emitTrades(source, trades) {
    if (!trades || !trades.length) {
      return
    }

    this.emit('trades', trades)

    return true
  }

  /**
   * Emit liquidations to server
   * @param {string} source api id
   * @param {Trade[]} trades
   */
  emitLiquidations(source, trades) {
    if (!trades || !trades.length) {
      return
    }

    this.emit('liquidations', trades)

    return true
  }

  startKeepAlive(
    api,
    payload:
      | {
          channel?: string
          type?: string
          event?: string
          op?: string
          method?: string
          id?: number
          params?: Array<any>
        }
      | string
      | (() => any) = { event: 'ping' },
    every = 30000
  ) {
    const keepAliveId = api._id || api.url

    if (this.keepAliveIntervals[keepAliveId]) {
      this.stopKeepAlive(api)
    }

    this.keepAliveIntervals[keepAliveId] = setInterval(() => {
      if (api.readyState === WebSocket.OPEN) {
        api.send(
          typeof payload === 'function'
            ? JSON.stringify(payload())
            : typeof payload === 'string'
              ? payload
              : JSON.stringify(payload)
        )
      }
    }, every)
  }

  stopKeepAlive(api) {
    const keepAliveId = api._id || api.url

    if (!this.keepAliveIntervals[keepAliveId]) {
      return
    }

    console.debug(
      `[${this.id}] stop keepalive for ws ${api.url} (${keepAliveId})`
    )

    clearInterval(this.keepAliveIntervals[keepAliveId])
    delete this.keepAliveIntervals[keepAliveId]
  }

  markLoadingAsCompleted(
    type: { [url: string]: ApiStateChangeResolver },
    id: string,
    success: boolean
  ) {
    if (type[id]) {
      type[id].resolver(success)
      delete type[id]
    }
  }

  getTimeoutDelay(url: string, minDelay = 1000, maxDelay = 60000) {
    const currentDelay = Math.min(
      maxDelay,
      Math.max(minDelay, this.scheduledOperationsDelays[url] || 0)
    )

    this.scheduledOperationsDelays[url] = Math.min(maxDelay, currentDelay * 1.5)

    return currentDelay
  }

  markPairAsConnected(api, pair) {
    const pendingIndex = api._pending.indexOf(pair)

    if (pendingIndex !== -1) {
      api._pending.splice(pendingIndex, 1)
    } else {
      console.warn(
        `[${this.id}.markPairAsConnected] ${pair} appears to be NOT connecting anymore (prevent undesired subscription)`
      )
      return false
    }

    const connectedIndex = api._connected.indexOf(pair)

    if (connectedIndex !== -1) {
      console.debug(
        `[${this.id}.markPairAsConnected] ${pair} is already in the _connected list (prevent double subscription)`
      )
      return false
    }

    api._connected.push(pair)

    return true
  }

  markPairAsDisconnected(api, pair) {
    const pendingIndex = api._pending.indexOf(pair)

    if (pendingIndex !== -1) {
      // this shouldn't happen most of the time
      // but unlink(pair) can be called before during a ws.open which is the case we handle here

      console.debug(
        `[${this.id}.markPairAsDisconnected] ${pair} was NOT yet connected to api (prevent unsubscription of non connected pair)`
      )

      api._pending.splice(pendingIndex, 1)

      return false
    }

    const connectedIndex = api._connected.indexOf(pair)

    if (connectedIndex === -1) {
      console.debug(
        `[${this.id}.markPairAsDisconnected] ${pair} was NOT found in in the _connected list (prevent double unsubscription)`
      )
      return false
    }

    api._connected.splice(connectedIndex, 1)

    return true
  }

  getEstimatedTimeToConnect(count) {
    if (!this.delayBetweenMessages) {
      return count
    }

    const delay = count * this.delayBetweenMessages
    const apisCount = Math.ceil(count / this.maxConnectionsPerApi)

    if (this.maxConnectionsPerApi && count > this.maxConnectionsPerApi) {
      return (delay / Math.ceil(count / this.maxConnectionsPerApi)) * apisCount
    }

    return delay
  }

  reconnectAllClosedApis() {
    this.scheduledOperationsDelays = {}
    let isReconnecting = false

    for (const api of this.apis.slice()) {
      if (api.readyState == WebSocket.CLOSED) {
        if (this.reconnectApi(api)) {
          isReconnecting = true
        }
      }
    }

    return isReconnecting
  }
}

export default Exchange
