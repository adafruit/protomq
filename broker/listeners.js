import { map } from 'lodash-es'
import { decodeByTopic } from '../protobufs.js'

// get all clients from broker, transformed to plain data
export const getClientsState = broker =>
  map(broker.clients, ({ id, subscriptions }) => {
    return { id, subscriptions: Object.keys(subscriptions || {}) }
  })

// CONSTANTS
const EVENT_NAMES = [
  'client',
  'clientReady',
  'clientDisconnect',
  'clientError',
  'connectionError',
  'keepaliveTimeout',
  'publish',
  'ack',
  'ping',
  'subscribe',
  'unsubscribe',
  'connackSent',
  'closed'
]

// HELPERS
const
  // Topic-shape decode covering both V1 (+/wprsnpr/#) and V2 (ws-b2d/ws-d2b).
  tryProtobufDecode = (topic, payload) => {
    const decoded = decodeByTopic(topic, payload)
    if (!decoded) return null
    return decoded.type.toObject(decoded.message, { enums: String, defaults: false })
  },

  // HH:MM:SS.mmm, local time, to line broker events up with other logs
  timestamp = () => {
    const now = new Date()
    const pad = (n, width = 2) => String(n).padStart(width, '0')
    return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`
  },

  log = (...args) => console.log(`[${timestamp()}]`, ...args),

  // Why a client went away, for its clientDisconnect. aedes sets
  // _disconnected only on a DISCONNECT packet; _keepaliveTimedOut is set
  // by our keepaliveTimeout handler, which fires before the close.
  disconnectReason = client => {
    if (client._disconnected) return 'DISCONNECT packet'
    if (client._keepaliveTimedOut) return 'keepalive timeout'
    return 'connection closed without DISCONNECT'
  },

  // Log a DISCONNECT packet when it arrives, ahead of the close it causes.
  // Taps aedes' private per-client parser, so guard against its absence.
  watchForDisconnectPacket = client => {
    client._parser?.on?.('packet', packet => {
      if (packet.cmd === 'disconnect') log(`DISCONNECT packet (${client.id})`)
    })
  },

  formatPacket = packet => {
    if (!packet) return 'packet unavailable'
    const decoded = tryProtobufDecode(packet.topic, packet.payload)
    if (decoded) {
      return `${packet.topic}\n  ${JSON.stringify(decoded)}`
    }
    return { topic: packet.topic, payload_str: packet.payload?.toString() }
  },
  addListeners = (broker, listeners, options={}) => {
    const handledEvents = Object.keys(listeners)

    handledEvents.forEach(eventName => {
      const eventHandler = listeners[eventName]
      if(options.curryBroker) {
        const boundHandler = eventHandler.bind(eventHandler, broker)
        broker.on(eventName, boundHandler)
      } else {
        broker.on(eventName, eventHandler)
      }
    })
  }

// GROUPS OF HANDLERS
const
  LOGGING = {
    client: client => {
      log(`connected (${client.id})`)
      watchForDisconnectPacket(client)
    },
    clientReady: client => log(`ready (${client.id})`),
    clientDisconnect: client => log(`disconnected (${client.id}): ${disconnectReason(client)}`),
    clientError: (client, error) => log(`error (${client.id}):`, error),
    connectionError: (client, error) => log(`connection error (${client.id}):`, error),
    keepaliveTimeout: client => {
      client._keepaliveTimedOut = true
      log(`keepalive timeout (${client.id}): no packet in ${client._keepaliveInterval} ms (1.5x keepalive)`)
    },
    publish: (packet, client) => log(`publish (${client?.id ?? 'broker'}):`, formatPacket(packet)),
    // ack: (packet, client) => log(`ack (${client.id}):`, formatPacket(packet)),
    // ping: (packet, client) => log(`ping (${client.id}):`, formatPacket(packet)),
    subscribe: (subscriptions, client) => log(`subscriptions (${client.id})`, map(subscriptions, "topic")),
    unsubscribe: (unsubscriptions, client) => log(`unsubscriptions (${client.id}):`, unsubscriptions),  // aedes passes string[], not {topic}[]
    // connackSent: (packet, client) => log(`connack (${client.id}):`, packet),
    closed: () => log("Broker closed."),
  },

  // publish state update whenever clients or subscriptions change
  emitState = (broker) => {
    // publish client data on magic topic
    broker.publish({ topic: "state/clients", payload: JSON.stringify(getClientsState(broker)) })
  },
  REACTIVE_EMITTERS = {
    client: emitState,
    clientDisconnect: emitState,
    subscribe: emitState,
    unsubscribe: emitState,
  }

export const
  addLoggingListeners = broker => {
    console.log(`Adding Logging Listeners to Broker '${broker.id}'`)
    addListeners(broker, LOGGING)
  },

  addReactiveEmitters = broker => {
    console.log(`Adding Reactive State-Change Emitter Listeners to Broker '${broker.id}'`)
    addListeners(broker, REACTIVE_EMITTERS, { curryBroker: true })
  }
