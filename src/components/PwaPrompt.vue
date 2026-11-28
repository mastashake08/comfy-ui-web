<script setup>
import { watch } from 'vue'
import { useRegisterSW } from 'virtual:pwa-register/vue'
import { toast } from 'vue-sonner'

// Ask before activating a new service worker so a reload never interrupts editing.
const { needRefresh, offlineReady, updateServiceWorker } = useRegisterSW({
  onRegisteredSW(_url, registration) {
    // Check for a new version every hour while the app stays open.
    if (registration) setInterval(() => registration.update(), 60 * 60 * 1000)
  },
})

watch(offlineReady, (ready) => {
  if (ready) toast.success('Ready to work offline', { description: 'The editor is cached; generating still needs your ComfyUI server.' })
})

watch(needRefresh, (need) => {
  if (!need) return
  toast.info('Update available', {
    description: 'A new version of Comfy UI Web is ready.',
    duration: Infinity,
    action: { label: 'Reload', onClick: () => updateServiceWorker(true) },
    onDismiss: () => (needRefresh.value = false),
  })
})
</script>

<template><span hidden /></template>
