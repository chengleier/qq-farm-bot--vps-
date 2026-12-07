import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'

interface MallItem {
  id: number
  name: string
  rewards: Array<{ id: number, name: string, count: number, image: string }>
  price: { id: number, count: number, name: string, balance: number | null }
  isFree: boolean
  limit: { remaining: number } | null
  purchasable: boolean
  unavailableReason: string
  discountText: string
  discountEndTime: number
}

export const useCouponMallStore = defineStore('coupon-mall', () => {
  const accountStore = useAccountStore()
  const goods = ref<MallItem[]>([])
  const loading = ref(false)
  const purchasing = ref(false)
  const error = ref('')
  let generation = 0
  let owner = ''

  function clear() {
    generation += 1
    owner = ''
    goods.value = []
    loading.value = false
    error.value = ''
  }

  function isCurrent(accountId: string, requestGeneration: number) {
    return String(accountStore.currentAccountId || '') === accountId && generation === requestGeneration
  }

  async function refresh() {
    const accountId = String(accountStore.currentAccountId || '')
    if (owner !== accountId) {
      clear()
      owner = accountId
    }
    if (!accountId || !accountStore.currentAccount?.running || loading.value || purchasing.value)
      return
    const requestGeneration = generation
    loading.value = true
    error.value = ''
    try {
      const { data } = await api.get('/api/game-mall', {
        headers: { 'x-account-id': accountId },
        params: { slotType: 1, subSlotType: 0 },
      })
      if (!data.ok)
        throw new Error(data.error || '点券商城加载失败')
      if (isCurrent(accountId, requestGeneration))
        goods.value = Array.isArray(data.data?.goods) ? data.data.goods : []
    }
    catch (cause: any) {
      if (isCurrent(accountId, requestGeneration))
        error.value = cause?.response?.data?.error || cause?.message || '点券商城加载失败'
    }
    finally {
      if (isCurrent(accountId, requestGeneration))
        loading.value = false
    }
  }

  function canAfford(item: MallItem) {
    return item.isFree || (item.price.balance !== null && item.price.count > 0 && item.price.balance >= item.price.count)
  }

  function maxQuantity(item: MallItem) {
    const affordable = item.isFree ? 99 : Math.floor(Number(item.price.balance || 0) / item.price.count)
    return Math.max(0, Math.min(99, item.limit?.remaining ?? 99, affordable))
  }

  const cards = computed(() => goods.value.map(item => ({
    ...item,
    goodsId: item.id,
    images: item.rewards.map(reward => reward.image).filter(Boolean),
    rewards: item.rewards.map(reward => ({ ...reward, itemId: reward.id })),
    price: item.price.count,
    currencyId: item.price.id,
    currencyName: item.price.name,
    canBuy: item.purchasable,
    isSoldOut: item.limit?.remaining === 0,
    discount: item.discountText,
    endTime: item.discountEndTime / 1000,
  })))

  async function purchase(item: MallItem, quantity: number, accountId: string) {
    if (purchasing.value)
      return { ok: false, error: '购买正在处理中' }
    if (owner !== accountId || String(accountStore.currentAccountId || '') !== accountId)
      return { ok: false, error: '账号已切换，请重新选择商品' }
    if (loading.value || !goods.value.includes(item) || !item.purchasable || !canAfford(item) || !Number.isInteger(quantity) || quantity < 1 || quantity > maxQuantity(item))
      return { ok: false, error: '商品状态或数量已变化，请刷新后重试' }
    const requestGeneration = generation
    purchasing.value = true
    try {
      const { data } = await api.post('/api/game-mall/purchase', {
        goodsId: item.id,
        count: quantity,
        slotType: 1,
        expectedPrice: { id: item.price.id, count: item.price.count, rewards: item.rewards.map(({ id, count }) => ({ id, count })) },
      }, { headers: { 'x-account-id': accountId } })
      if (!data.ok)
        throw new Error(data.error || '购买失败')
      if (isCurrent(accountId, requestGeneration)) {
        // 无论购买后的快照是否成功返回，都先使旧价格和库存失效。
        goods.value = Array.isArray(data.data?.catalog?.goods) ? data.data.catalog.goods : []
      }
      return { ok: true }
    }
    catch (cause: any) {
      if (isCurrent(accountId, requestGeneration))
        goods.value = []
      return { ok: false, error: cause?.response?.data?.error || cause?.message || '购买失败' }
    }
    finally {
      purchasing.value = false
      await refresh()
    }
  }

  return { goods, cards, loading, purchasing, error, clear, refresh, canAfford, maxQuantity, purchase }
})
