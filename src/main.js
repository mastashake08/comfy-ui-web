import { createApp } from 'vue'
import '@vue-flow/core/dist/style.css'
import '@vue-flow/core/dist/theme-default.css'
import '@vue-flow/controls/dist/style.css'
import '@vue-flow/minimap/dist/style.css'
import 'vue-sonner/style.css'
import './style.css'
import App from './App.vue'

createApp(App).mount('#app')

// Dev-only handle for automated browser tests.
if (import.meta.env.DEV) import('./lib/store.js').then((m) => (window.__comfy = m))
