import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { createPinia, setActivePinia } = require('pinia')
const ts = require('typescript')
const account = { currentAccountId: '1', currentAccount: { running: true } }
let requests = []
let getResponse
let postResponse
const api = {
  get: (...args) => { requests.push(['get', ...args]); return getResponse(...args) },
  post: (...args) => { requests.push(['post', ...args]); return postResponse(...args) },
}
const source = readFileSync(new URL('../src/stores/coupon-mall.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
})
const imports = {
  '@/api': { __esModule: true, default: api },
  '@/stores/account': { useAccountStore: () => account },
}
const module = { exports: {} }
new Function('require', 'module', 'exports', outputText)(id => imports[id] || require(id), module, module.exports)

function product(overrides = {}) {
  return { id: 55, name: '化肥礼包', price: { id: 1002, count: 20, name: '点券', balance: 85 }, rewards: [{ id: 1011, count: 3, name: '普通化肥', image: '/fertilizer.png' }], isFree: false, limit: { remaining: 2 }, purchasable: true, ...overrides }
}
function response(goods) {
  return { data: { ok: true, data: { goods } } }
}
function fresh() {
  setActivePinia(createPinia())
  account.currentAccountId = '1'
  account.currentAccount.running = true
  requests = []
  getResponse = async () => response([product()])
  postResponse = async () => ({ data: { ok: true, data: { catalog: null } } })
  return module.exports.useCouponMallStore()
}

test('mall slot 1 loads real products and adapts rewards, currency and limits to cards', async () => {
  const mall = fresh()
  await mall.refresh()
  assert.equal(requests[0][1], '/api/game-mall')
  assert.deepEqual(requests[0][2], { headers: { 'x-account-id': '1' }, params: { slotType: 1, subSlotType: 0 } })
  assert.equal(mall.cards[0].goodsId, 55)
  assert.equal(mall.cards[0].price, 20)
  assert.equal(mall.cards[0].rewards[0].itemId, 1011)
  assert.equal(mall.maxQuantity(mall.goods[0]), 2)
  assert.equal(mall.canAfford(mall.goods[0]), true)
})

test('purchase reuses server checks with confirmed price and rewards then reloads missing snapshot', async () => {
  const mall = fresh()
  await mall.refresh()
  const item = mall.goods[0]
  const result = await mall.purchase(item, 2, '1')
  assert.equal(result.ok, true)
  const post = requests.find(request => request[0] === 'post')
  assert.deepEqual(post.slice(1), ['/api/game-mall/purchase', {
    goodsId: 55, count: 2, slotType: 1,
    expectedPrice: { id: 1002, count: 20, rewards: [{ id: 1011, count: 3 }] },
  }, { headers: { 'x-account-id': '1' } }])
  assert.equal(requests.filter(request => request[0] === 'get').length, 2)
  assert.equal(mall.goods.length, 1)
  assert.equal(mall.purchasing, false)
})

test('unknown balances, limits, changed account and concurrent submits cannot create purchases', async () => {
  const mall = fresh()
  getResponse = async () => response([product({ price: { id: 1002, count: 20, balance: null } })])
  await mall.refresh()
  assert.equal((await mall.purchase(mall.goods[0], 1, '1')).ok, false)
  assert.equal(mall.canAfford(mall.goods[0]), false)
  getResponse = async () => response([product()])
  await mall.refresh()
  assert.equal((await mall.purchase(mall.goods[0], 3, '1')).ok, false)
  account.currentAccountId = '2'
  assert.equal((await mall.purchase(mall.goods[0], 1, '1')).ok, false)
  account.currentAccountId = '1'
  let complete
  postResponse = () => new Promise(resolve => { complete = resolve })
  const pending = mall.purchase(mall.goods[0], 1, '1')
  assert.equal((await mall.purchase(mall.goods[0], 1, '1')).ok, false)
  assert.equal(requests.filter(request => request[0] === 'post').length, 1)
  complete({ data: { ok: true, data: { catalog: null } } })
  await pending
})

test('old account requests cannot overwrite the next account and errors remain distinct from empty data', async () => {
  const mall = fresh()
  let complete
  getResponse = () => new Promise(resolve => { complete = resolve })
  const pending = mall.refresh()
  account.currentAccountId = '2'
  mall.clear()
  getResponse = async () => response([product({ id: 99 })])
  await mall.refresh()
  complete(response([product()]))
  await pending
  assert.equal(mall.goods[0].id, 99)
  getResponse = async () => { throw new Error('连接超时') }
  await mall.refresh()
  assert.equal(mall.error, '连接超时')
  assert.equal(mall.goods[0].id, 99)
  getResponse = async () => response([])
  await mall.refresh()
  assert.equal(mall.error, '')
  assert.deepEqual(mall.goods, [])
})
