import {store} from '../event-store.js'
import {guestBridge} from '../guest-bridge.js'
import {decodeKey} from './webhook.js'
import {createLinqRuntime} from './runtime.js'

// A wires these callback exports into events(..., {notifyApproved, revoke}).
// Production stays disconnected even if a preview variable is copied by mistake.
export function createPreviewRuntime(env = process.env) {
  if (env.VERCEL_ENV !== 'preview' || env.LINQ_INGRESS_ENABLED !== 'true' || env.LINQ_CONSUMER_ENABLED !== 'true')
    throw new Error('preview_disabled')
  const bridge = guestBridge({store, origin: env.FINDME_PRIVATE_ORIGIN,
    signingKey: decodeKey(env.LINQ_BRIDGE_KEY)})
  return createLinqRuntime({bridge, env})
}

const callback = name => async payload => {
  if (process.env.VERCEL_ENV !== 'preview' || process.env.LINQ_CONSUMER_ENABLED !== 'true') return 'disabled'
  return createPreviewRuntime()[name](payload)
}
export const notifyApproved = callback('notifyApproved')
export const revoke = callback('revoke')
