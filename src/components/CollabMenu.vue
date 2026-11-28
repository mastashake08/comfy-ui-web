<script setup>
import { computed, ref, watch, onMounted } from 'vue'
import { Users, Copy, Check, LogOut, Radio, UserX, Loader2, Link } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Avatar, AvatarFallback, AvatarGroup } from '@/components/ui/avatar'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { collab, startSession, joinSession, leaveSession, kick, inviteLink, parseJoinCode } from '@/lib/collab.js'
import { state, toast } from '@/lib/store.js'

const open = ref(false)
const name = ref(collab.name)
const joinCode = ref('')
const copied = ref(false)
const pendingJoin = ref(null) // session id from an invite link in the URL
const busy = computed(() => collab.role === 'starting' || collab.role === 'joining')
const others = computed(() => collab.peers.filter((p) => p.id !== collab.self?.id))

watch(() => collab.name, (n) => (name.value = n))

function initials(n) {
  return (
    String(n || '?')
      .split(/\s+/)
      .map((w) => w[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() || '?'
  )
}

async function copyLink() {
  try {
    await navigator.clipboard.writeText(inviteLink())
    copied.value = true
    setTimeout(() => (copied.value = false), 1800)
  } catch {
    toast('Could not copy; select the link and copy it manually.', 'warn')
  }
}

async function start() {
  await startSession(name.value)
}

async function join(code = joinCode.value) {
  const ok = await joinSession(code, name.value)
  if (ok) {
    open.value = false
    pendingJoin.value = null
  }
}

// Invite links look like …/#join=cuw-xxxx: ask for a name, then join.
onMounted(() => {
  const code = parseJoinCode(location.hash)
  if (code) {
    pendingJoin.value = code
    history.replaceState(null, '', location.pathname + location.search)
  }
})
</script>

<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <Button variant="outline" size="sm" class="gap-1.5 px-2" title="Collaborate">
        <template v-if="collab.peers.length">
          <AvatarGroup class="-space-x-1.5">
            <Avatar v-for="p in collab.peers.slice(0, 4)" :key="p.id" class="size-5 ring-2 ring-sidebar">
              <AvatarFallback class="text-[9px] font-semibold text-black" :style="{ background: p.color }">{{ initials(p.name) }}</AvatarFallback>
            </Avatar>
          </AvatarGroup>
          <span v-if="collab.peers.length > 4" class="text-xs text-muted-foreground">+{{ collab.peers.length - 4 }}</span>
          <Radio class="size-3.5 text-success" />
        </template>
        <template v-else>
          <Users />
          <span class="hidden md:inline">Collaborate</span>
        </template>
      </Button>
    </PopoverTrigger>

    <PopoverContent align="end" class="w-80">
      <!-- In a session -->
      <div v-if="collab.role === 'host' || collab.role === 'guest'" class="grid gap-3">
        <div class="flex items-center gap-2">
          <Radio class="size-4 text-success" />
          <h3 class="text-sm font-medium">{{ collab.role === 'host' ? 'You are hosting' : 'In a session' }}</h3>
        </div>

        <div v-if="collab.role === 'host'" class="grid gap-1.5">
          <Label>Invite link</Label>
          <div class="flex gap-1.5">
            <Input :model-value="inviteLink()" readonly class="h-8 font-mono text-xs" @focus="$event.target.select()" />
            <Button size="icon-sm" variant="outline" title="Copy invite link" @click="copyLink">
              <Check v-if="copied" class="text-success" />
              <Copy v-else />
            </Button>
          </div>
          <p class="text-xs text-muted-foreground">
            Anyone with this link can edit the graph and queue runs. Every run executes on your ComfyUI server.
          </p>
        </div>
        <p v-else class="text-xs text-muted-foreground">
          You're editing the host's graph. Queue runs on the host's computer; progress and results stream back to you.
        </p>

        <Separator />
        <ul class="grid gap-1">
          <li v-for="p in collab.peers" :key="p.id" class="flex items-center gap-2 text-sm">
            <Avatar class="size-6">
              <AvatarFallback class="text-[10px] font-semibold text-black" :style="{ background: p.color }">{{ initials(p.name) }}</AvatarFallback>
            </Avatar>
            <span class="min-w-0 flex-1 truncate">
              {{ p.name }}
              <span v-if="p.id === collab.self?.id" class="text-muted-foreground">(you)</span>
              <span v-if="p.host" class="text-muted-foreground">· host</span>
            </span>
            <Button v-if="collab.role === 'host' && p.id !== collab.self?.id" variant="ghost" size="icon-xs" title="Remove from session" @click="kick(p.id)">
              <UserX />
            </Button>
          </li>
        </ul>
        <p v-if="collab.role === 'host' && !others.length" class="text-xs text-muted-foreground">Waiting for people to join…</p>

        <Button variant="outline" size="sm" @click="leaveSession()">
          <LogOut /> {{ collab.role === 'host' ? 'End session' : 'Leave session' }}
        </Button>
      </div>

      <!-- Not in a session -->
      <div v-else class="grid gap-3">
        <div class="flex items-center gap-2">
          <Users class="size-4 text-muted-foreground" />
          <h3 class="text-sm font-medium">Build together</h3>
        </div>
        <div class="grid gap-1.5">
          <Label for="collab-name">Your name</Label>
          <Input id="collab-name" v-model="name" placeholder="e.g. Jordan" maxlength="40" />
        </div>
        <Button :disabled="busy || state.connection !== 'connected'" @click="start">
          <Loader2 v-if="collab.role === 'starting'" class="animate-spin" />
          <Radio v-else />
          Start a session
        </Button>
        <p v-if="state.connection !== 'connected'" class="-mt-1 text-xs text-muted-foreground">Connect to your ComfyUI server to host.</p>

        <Separator />
        <form class="grid gap-1.5" @submit.prevent="join()">
          <Label for="collab-join">Join with a link or code</Label>
          <div class="flex gap-1.5">
            <Input id="collab-join" v-model="joinCode" placeholder="Paste invite link" class="h-8 text-xs" />
            <Button type="submit" size="sm" variant="secondary" :disabled="busy || !joinCode.trim()">
              <Loader2 v-if="collab.role === 'joining'" class="animate-spin" />
              <Link v-else />
              Join
            </Button>
          </div>
        </form>
        <p v-if="collab.error" class="rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive">{{ collab.error }}</p>
        <p class="text-[11px] leading-snug text-muted-foreground">
          Peer-to-peer over WebRTC. Connections are set up through the free public PeerJS server; your graph data goes
          directly between browsers.
        </p>
      </div>
    </PopoverContent>
  </Popover>

  <!-- Opened from an invite link -->
  <Dialog :open="!!pendingJoin" @update:open="(o) => !o && (pendingJoin = null)">
    <DialogContent class="sm:max-w-sm">
      <DialogHeader>
        <DialogTitle>Join a session</DialogTitle>
        <DialogDescription>
          You've been invited to build a graph together. Your current canvas will be replaced by the host's graph while
          you're connected.
        </DialogDescription>
      </DialogHeader>
      <form id="join-form" class="grid gap-1.5" @submit.prevent="join(pendingJoin)">
        <Label for="join-name">Your name</Label>
        <Input id="join-name" v-model="name" placeholder="e.g. Jordan" maxlength="40" autofocus />
      </form>
      <p v-if="collab.error" class="rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive">{{ collab.error }}</p>
      <DialogFooter>
        <Button variant="ghost" @click="pendingJoin = null">Cancel</Button>
        <Button type="submit" form="join-form" :disabled="busy">
          <Loader2 v-if="collab.role === 'joining'" class="animate-spin" />
          Join
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
