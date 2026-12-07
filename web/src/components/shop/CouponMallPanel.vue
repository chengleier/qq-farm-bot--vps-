<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { ref, watch } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import MallGoodsCard from '@/components/shop/MallGoodsCard.vue'
import PurchaseQuantityModal from '@/components/shop/PurchaseQuantityModal.vue'
import ShopEmptyState from '@/components/shop/ShopEmptyState.vue'
import { useAccountStore } from '@/stores/account'
import { useCouponMallStore } from '@/stores/coupon-mall'
import { useToastStore } from '@/stores/toast'

const emit = defineEmits<{ (event: 'purchased'): void }>()
const accountStore = useAccountStore()
const mall = useCouponMallStore()
const toast = useToastStore()
const { goods, cards, loading, purchasing, error } = storeToRefs(mall)
const selection = ref<{ item: (typeof goods.value)[number], accountId: string } | null>(null)

function choose(goodsId: number) {
  const item = goods.value.find(goods => goods.id === goodsId)
  if (item && !loading.value && !purchasing.value)
    selection.value = { item, accountId: String(accountStore.currentAccountId) }
}

function statusLabel(index: number) {
  const item = goods.value[index]!
  if (!item.purchasable)
    return item.unavailableReason || '暂不可购买'
  if (!mall.canAfford(item))
    return item.price.balance === null ? '余额未确认' : '余额不足'
  return item.isFree ? '可免费领' : '可购买'
}

async function buy(quantity: number) {
  const target = selection.value
  if (!target)
    return
  const result = await mall.purchase(target.item, quantity, target.accountId)
  if (String(accountStore.currentAccountId) !== target.accountId)
    return
  selection.value = null
  if (result.ok) {
    toast.success('购买成功')
    emit('purchased')
  }
  else {
    toast.error(result.error || '购买失败')
  }
}

watch(() => [accountStore.currentAccountId, accountStore.currentAccount?.running], () => {
  selection.value = null
  mall.clear()
  if (accountStore.currentAccount?.running)
    mall.refresh()
}, { immediate: true })

defineExpose({ refresh: mall.refresh })
</script>

<template>
  <div class="space-y-4">
    <ShopEmptyState v-if="!accountStore.currentAccount?.running" message="请先启动当前账号，再加载点券商城。" />
    <template v-else>
      <div v-if="error" class="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">
        <span>{{ error }}</span>
        <BaseButton size="sm" :disabled="purchasing" :loading="loading" @click="mall.refresh()">重试</BaseButton>
      </div>
      <ShopEmptyState v-if="loading && !goods.length" message="正在加载点券商城…" />
      <ShopEmptyState v-else-if="!error && !goods.length" message="当前暂无点券商城商品。" />
      <div class="grid grid-cols-[repeat(auto-fill,minmax(156px,1fr))] gap-3">
        <MallGoodsCard
          v-for="(item, index) in cards"
          :key="item.goodsId"
          :item="item"
          :can-afford="!loading && !purchasing && mall.canAfford(goods[index]!)"
          :status-label="statusLabel(index)"
          :hint="goods[index]!.limit ? `剩余限购 ${goods[index]!.limit!.remaining}` : ''"
          @buy="choose(item.goodsId)"
        />
      </div>
    </template>
    <PurchaseQuantityModal
      v-if="selection"
      :show="true"
      :item-name="selection.item.name"
      :unit-price="selection.item.price.count"
      :currency-label="selection.item.price.name"
      :balance="selection.item.price.balance"
      :is-free="selection.item.isFree"
      :max-quantity="mall.maxQuantity(selection.item)"
      :loading="purchasing"
      @confirm="buy"
      @close="!purchasing && (selection = null)"
    />
  </div>
</template>
