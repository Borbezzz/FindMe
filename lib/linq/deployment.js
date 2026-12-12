import {store} from '../event-store.js'
import {guestBridge} from '../guest-bridge.js'
import {decodeKey} from './webhook.js'
import {createLinqRuntime} from './runtime.js'

// Both flags alone must never promote a preview to live messaging.
export function messagingEnabled(env) {
  if (env.LINQ_INGRESS_ENABLED !== 'true' || env.LINQ_CONSUMER_ENABLED !== 'true') return false
  if (env.VERCEL_ENV === 'preview') return env.LINQ_MODE === 'sandbox' && validTestSender(env)
  if (env.VERCEL_ENV !== 'production' || env.FINDME_PRIVATE_ORIGIN !== 'https://findme-shipmas.vercel.app') return false
  return env.LINQ_MODE === 'live' || env.LINQ_MODE === 'sandbox'
}

// Linq sandbox guests initiate their own chats. Keep preview traffic isolated.
export const testPhoneOnly = env => env.LINQ_MODE === 'sandbox' && env.VERCEL_ENV !== 'production'

const validTestSender = env => /^[a-f0-9]{64}$/.test(env.LINQ_TEST_SENDER_HASH)

export function deployedBridge(env = process.env) {
  if (!messagingEnabled(env)) throw new Error('messaging_disabled')
  return guestBridge({store, origin: env.FINDME_PRIVATE_ORIGIN,
    signingKey: decodeKey(env.LINQ_BRIDGE_KEY)})
}

export function createDeploymentRuntime(env = process.env) {
  return createLinqRuntime({bridge:deployedBridge(env), env})
}

const callback = name => async payload => {
  if (!messagingEnabled(process.env)) return 'disabled'
  return createDeploymentRuntime()[name](payload)
}
export const notifyApproved = callback('notifyApproved')
export const revoke = callback('revoke')
