<script setup lang="ts">
import { ref, watch } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'

const account = useAccountStore()
const enabled = ref(true)
const intervalMinutes = ref(60)
const busy = ref(false)
const loaded = ref(false)
const message = ref('')
let generation = 0
watch(() => account.currentAccountId, async (value) => {
  const version = ++generation
  loaded.value = false
  message.value = ''
  if (!value) { busy.value = false; return }
  busy.value = true
  try {
    const { data } = await api.get('/api/settings', { headers: { 'x-account-id': String(value) } })
    if (version !== generation) return
    if (!data?.ok) throw new Error(data?.error || '配置读取失败')
    enabled.value = data.data.autoCodeRefresh?.enabled !== false
    intervalMinutes.value = data.data.autoCodeRefresh?.intervalMinutes || 60
    loaded.value = true
  }
  catch (error: any) { if (version === generation) message.value = error?.response?.data?.error || error.message }
  finally { if (version === generation) busy.value = false }
}, { immediate: true })

async function save() {
  const id = String(account.currentAccountId || '')
  if (!id || busy.value || !loaded.value) return
  const version = generation
  busy.value = true
  message.value = ''
  try {
    const { data } = await api.post('/api/settings/save', { autoCodeRefresh: { enabled: enabled.value, intervalMinutes: intervalMinutes.value } }, { headers: { 'x-account-id': id } })
    if (version !== generation) return
    if (!data?.ok) throw new Error(data?.error || '保存失败')
    enabled.value = data.data.autoCodeRefresh.enabled
    intervalMinutes.value = data.data.autoCodeRefresh.intervalMinutes
    message.value = '已保存'
  }
  catch (error: any) { if (version === generation) message.value = error?.response?.data?.error || error.message }
  finally { if (version === generation) busy.value = false }
}
</script>

<template>
  <section class="border border-gray-200 rounded-lg bg-white p-4 space-y-3 dark:border-gray-700 dark:bg-gray-800">
    <h4 class="text-base font-bold">微信自动刷新与掉线重登</h4>
    <p class="text-xs text-gray-500">当前账号单独保存。微信扫码凭证每 30 分钟保活；启用后定时换 Code，掉线后自动重登。手动停止会取消自动任务。</p>
    <p v-if="!account.currentAccountId" class="text-sm">请先选择账号</p>
    <template v-else>
      <BaseSwitch v-model="enabled" label="启用自动刷新与掉线重登" :disabled="busy || !loaded" />
      <BaseInput v-model.number="intervalMinutes" type="number" label="定时刷新间隔（分钟）" min="10" max="1440" :disabled="busy || !loaded" />
      <BaseButton :loading="busy" :disabled="!loaded" @click="save">保存微信刷新设置</BaseButton>
    </template>
    <p v-if="message" role="status" class="text-sm">{{ message }}</p>
  </section>
</template>
