import {attachments,maxUrlPhotos} from './attachments.js'
import {digest} from './store.js'

const ROOT = 'https://api.linqapp.com/api/partner/v3'
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(value)

export function linqClient({apiKey, key, fetchImpl = fetch, timeoutMs = 6000}) {
  if (!apiKey || !Buffer.isBuffer(key) || key.length !== 32) throw new Error('linq_unconfigured')
  const request = async (path, body, timeout=timeoutMs) => {
    try {
      const response = await fetchImpl(`${ROOT}${path}`, {
        method: body ? 'POST' : 'GET', redirect: 'error', cache: 'no-store',
        headers: {Authorization: `Bearer ${apiKey}`, ...(body ? {'Content-Type': 'application/json'} : {})},
        ...(body ? {body: JSON.stringify(body)} : {}), signal: AbortSignal.timeout(timeout)
      })
      if (!response.ok) throw new Error()
      if (body) { await response.body?.cancel(); return }
      // Provider metadata is transient; never return or log handles/names.
      return await response.json()
    } catch { throw new Error('linq_unavailable') }
  }
  async function checkChat(chatId,senderHash){
      if(!identifier(chatId))throw Error('invalid_chat')
      const chat = await request(`/chats/${encodeURIComponent(chatId)}`)
      const handles = chat?.handles
      const peers = Array.isArray(handles) ? handles.filter(h => h.is_me !== true && !h.left_at && h.status !== 'left' && h.status !== 'removed') : []
      if (chat?.id !== chatId || chat.is_group !== false || peers.length !== 1 ||
          typeof peers[0].handle !== 'string' || peers[0].is_me !== false ||
          digest(key, 'sender', peers[0].handle) !== senderHash ||
          chat.health_status?.status === 'OPTED_OUT') throw new Error('private_chat_unavailable')
  }
  return {
    checkChat,attachments:attachments({apiKey,fetchImpl,timeoutMs}),
    async sendPrivate({chatId, senderHash, text, operationId, media=[], beforeSend = async () => {}}) {
      if (!Array.isArray(media) || media.length>maxUrlPhotos || !identifier(chatId) || !/^[a-f0-9]{64}$/.test(senderHash) ||
          !/^[a-f0-9]{64}$/.test(operationId) || typeof text !== 'string' || !text || text.length > 4096)
        throw new Error('invalid_reply')
      await checkChat(chatId,senderHash)
      // Recheck STOP, DELETE and host revocation after the provider lookup.
      await beforeSend()
      await request(`/chats/${encodeURIComponent(chatId)}/messages`, {
        message: {parts: [{type: 'text', value: text},...media.map(url=>({type:'media',url}))], idempotency_key: operationId}
      },media.length ? Math.max(timeoutMs,20000) : timeoutMs)
    }
  }
}
