// 進行中新聞稿(ts-press)轉接：權限與依負責人過濾。用假的 Firestore 與假的 fetch，不連網路。
import test from 'node:test'
import assert from 'node:assert/strict'
import { getPressInProgressCore } from '../index.js'

const USERS = {
  'boss@x.com': { role: 'manager', displayName: '主管' },
  'rachel@x.com': { role: 'planner', displayName: 'Rachel', notifyEmail: 'rachelin7592@gmail.com' },
  'des@x.com': { role: 'designer', displayName: 'Des' },
  'req@x.com': { role: 'requester', displayName: 'Req' },
  'gone@x.com': { role: 'manager', active: false },
}
const fakeDb = { collection: () => ({ doc: (id) => ({ get: async () => ({ exists: !!USERS[id], data: () => USERS[id] }) }) }) }

const ITEMS = [
  { id: 'a', title: 'B 稿', category: 'brand', scheduledDate: '2026-12-16', ownerEmail: 'rachelin7592@gmail.com', ownerName: 'Rachel', secret: 'x' },
  { id: 'b', title: 'A 稿', category: 'industrial', scheduledDate: '2026-12-04', ownerEmail: 'other@x.com', ownerName: 'Other' },
  { id: 'c', title: '未排程', category: 'brand', scheduledDate: '', ownerEmail: 'rachelin7592@gmail.com', ownerName: 'Rachel' },
]
const okFetch = async () => ({ ok: true, json: async () => ({ items: ITEMS }) })
const run = (email, opts = {}) => getPressInProgressCore(fakeDb, email, { apiKey: 'k', fetchImpl: okFetch, ...opts })

test('主管看到全部，依計畫發送日排序、未排程排最後，且只回傳需要的欄位', async () => {
  const { items } = await run('boss@x.com')
  assert.deepEqual(items.map(i => i.id), ['b', 'a', 'c'])
  assert.deepEqual(Object.keys(items[0]).sort(), ['category', 'id', 'ownerName', 'scheduledDate', 'title'])
})

test('Planner 只看到負責人是自己的(以通知信箱或名字對到)', async () => {
  const { items } = await run('rachel@x.com')
  assert.deepEqual(items.map(i => i.id), ['a', 'c'])
})

test('設計師對不到負責人時是空清單', async () => {
  assert.deepEqual((await run('des@x.com')).items, [])
})

test('申請人、停用帳號、非白名單、未登入都不能看', async () => {
  for (const e of ['req@x.com', 'gone@x.com', 'nobody@x.com', '']) {
    await assert.rejects(() => run(e), /權限|登入/)
  }
})

test('金鑰帶在 x-api-key，沒設金鑰直接拒絕', async () => {
  let seen
  await run('boss@x.com', { fetchImpl: async (_u, o) => { seen = o.headers['x-api-key']; return okFetch() } })
  assert.equal(seen, 'k')
  await assert.rejects(() => run('boss@x.com', { apiKey: '' }), /金鑰/)
})

test('上游失敗時回「暫時讀不到」，不外洩細節', async () => {
  await assert.rejects(() => run('boss@x.com', { fetchImpl: async () => ({ ok: false, status: 401 }) }), /暫時讀不到/)
  await assert.rejects(() => run('boss@x.com', { fetchImpl: async () => { throw new Error('boom') } }), /暫時讀不到/)
})
