<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'

type Disposition = 'PENDING' | 'KEEP' | 'ARCHIVE' | 'TRASH' | 'UNSUBSCRIBE' | 'BLOCK'

interface AccountProject {
  name: string
  email: string
  provider: string
}

interface SenderRow {
  rootDomain: string
  exactAddresses: string[]
  totalMessages: number
  unreadMessages: number
  unreadRatio: number
  firstSeen: string | null
  lastSeen: string | null
  category: string
  disposition: Disposition
}

interface MessagePreview {
  uid: number
  senderAddress: string
  subject: string
  receivedAt: string | null
  unread: boolean
  sensitiveTerms: string[]
}

const projects = ref<AccountProject[]>([])
const selectedProject = ref('')
const senders = ref<SenderRow[]>([])
const selected = ref<SenderRow | null>(null)
const messagePreviews = ref<MessagePreview[]>([])
const filter = ref<'ALL' | 'SAFE' | 'BULK'>('ALL')
const loadingProjects = ref(true)
const loadingSenders = ref(false)
const loadingMessages = ref(false)
const savingDisposition = ref(false)
const apiError = ref('')
let senderLoadId = 0
let messageLoadId = 0

const selectedAccount = computed(() =>
  projects.value.find((project) => project.name === selectedProject.value) ?? null
)
const queuedCount = computed(() =>
  senders.value.filter((sender) => sender.disposition !== 'PENDING').length
)

const visibleSenders = computed(() => {
  if (filter.value === 'SAFE') {
    return senders.value.filter((sender) => sender.category.includes('Safe'))
  }
  if (filter.value === 'BULK') {
    return senders.value.filter((sender) => sender.category !== 'Individual / Safe')
  }
  return senders.value
})

onMounted(async () => {
  try {
    projects.value = await requestJson<AccountProject[]>('/api/projects')
    if (projects.value.length > 0) selectedProject.value = projects.value[0].name
  } catch (error) {
    apiError.value = getErrorMessage(error)
  } finally {
    loadingProjects.value = false
  }
})

watch(selectedProject, () => {
  void loadSenders()
})

async function loadSenders(): Promise<void> {
  const loadId = ++senderLoadId
  messageLoadId += 1
  selected.value = null
  senders.value = []
  messagePreviews.value = []
  loadingMessages.value = false
  apiError.value = ''
  if (!selectedProject.value) return

  loadingSenders.value = true
  try {
    const data = await requestJson<SenderRow[]>(
      `/api/${encodeURIComponent(selectedProject.value)}/senders`
    )
    if (loadId !== senderLoadId) return
    senders.value = data
    selected.value = data[0] ?? null
    if (data[0]) void loadMessagePreviews(data[0])
  } catch (error) {
    if (loadId === senderLoadId) apiError.value = getErrorMessage(error)
  } finally {
    if (loadId === senderLoadId) loadingSenders.value = false
  }
}

function selectSender(sender: SenderRow): void {
  selected.value = sender
  void loadMessagePreviews(sender)
}

async function loadMessagePreviews(sender: SenderRow): Promise<void> {
  const loadId = ++messageLoadId
  messagePreviews.value = []
  apiError.value = ''
  loadingMessages.value = true

  try {
    const previews = await requestJson<MessagePreview[]>(
      `/api/${encodeURIComponent(selectedProject.value)}/senders/${encodeURIComponent(sender.rootDomain)}/messages?limit=8`
    )
    if (loadId === messageLoadId) messagePreviews.value = previews
  } catch (error) {
    if (loadId === messageLoadId) apiError.value = getErrorMessage(error)
  } finally {
    if (loadId === messageLoadId) loadingMessages.value = false
  }
}

async function setDisposition(sender: SenderRow, disposition: Disposition): Promise<void> {
  if (!selectedProject.value) return
  savingDisposition.value = true
  apiError.value = ''

  try {
    await requestJson<{ senderKey: string; disposition: Disposition; queued: boolean }>(
      `/api/${encodeURIComponent(selectedProject.value)}/disposition`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ senderKey: sender.rootDomain, disposition })
      }
    )
    sender.disposition = disposition
  } catch (error) {
    apiError.value = getErrorMessage(error)
  } finally {
    savingDisposition.value = false
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null
    throw new Error(body?.error ?? `Request failed (${response.status})`)
  }
  return await response.json() as T
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'An unexpected request error occurred'
}

function formatPercent(value: number): string {
  return `${Math.round(value * 100)}%`
}

function formatDate(value: string | null): string {
  if (!value) return 'Date unavailable'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleString()
}
</script>

<template>
  <div class="app-shell">
    <header class="topbar">
      <div class="brand">
        <span class="brand-mark">MS</span>
        <div>
          <h1>Mail-Stop</h1>
          <p>Inbox cleanup workspace</p>
        </div>
      </div>
      <label class="account-picker">
        <span class="sr-only">Select inbox</span>
        <select v-model="selectedProject" :disabled="loadingProjects || projects.length === 0">
          <option value="" disabled>Select an inbox</option>
          <option v-for="project in projects" :key="project.name" :value="project.name">
            {{ project.name }} — {{ project.email }}
          </option>
        </select>
      </label>
    </header>

    <main>
      <section class="summary">
        <div>
          <p class="eyebrow">Review queue</p>
          <h2>Sender groups</h2>
        </div>
        <div class="summary-actions">
          <span>{{ queuedCount }} queued</span>
          <button class="primary" disabled title="Mailbox actions are not implemented yet">
            Live execution not available yet
          </button>
        </div>
      </section>

      <p v-if="apiError" class="notice error" role="alert">{{ apiError }}</p>
      <p v-if="loadingProjects || loadingSenders" class="notice" role="status">
        {{ loadingProjects ? 'Loading inboxes…' : 'Loading sender index…' }}
      </p>

      <section v-if="!loadingProjects && projects.length === 0" class="notice empty">
        No inbox projects found. Add one with
        <code>npm run mail-stop -- account add &lt;name&gt; --email &lt;address&gt;</code>.
      </section>

      <template v-if="selectedProject && !loadingProjects">
        <nav class="filters" aria-label="Sender filters">
          <button :class="{ active: filter === 'ALL' }" @click="filter = 'ALL'">All</button>
          <button :class="{ active: filter === 'BULK' }" @click="filter = 'BULK'">Bulk / organization</button>
          <button :class="{ active: filter === 'SAFE' }" @click="filter = 'SAFE'">Safe / individual</button>
          <button class="refresh-button" :disabled="loadingSenders" @click="loadSenders">
            Refresh index
          </button>
        </nav>

        <section
          v-if="!loadingSenders && senders.length === 0 && !apiError"
          class="notice empty"
        >
          No indexed senders for this inbox yet. Run
          <code>npm run mail-stop -- analyze {{ selectedProject }}</code>
          to import message metadata.
        </section>

        <div v-if="senders.length > 0" class="workspace">
          <section class="sender-table" aria-label="Sender groups">
            <div class="table-head">
              <span>Sender / organization</span>
              <span>Messages</span>
              <span>Unread</span>
              <span>Disposition</span>
            </div>

            <button
              v-for="sender in visibleSenders"
              :key="sender.rootDomain"
              class="sender-row"
              :class="{ selected: selected?.rootDomain === sender.rootDomain }"
              @click="selectSender(sender)"
            >
              <span class="sender-main">
                <strong>{{ sender.rootDomain }}</strong>
                <small>{{ sender.category }}</small>
              </span>
              <span>{{ sender.totalMessages }}</span>
              <span>
                {{ sender.unreadMessages }}
                <small>{{ formatPercent(sender.unreadRatio) }}</small>
              </span>
              <span class="disposition" :class="sender.disposition.toLowerCase()">
                {{ sender.disposition }}
              </span>
            </button>
            <p v-if="visibleSenders.length === 0" class="table-empty">
              No sender groups match this filter.
            </p>
          </section>

          <aside v-if="selected" class="details">
            <p class="eyebrow">Selected organization</p>
            <h3>{{ selected.rootDomain }}</h3>
            <p class="category">{{ selected.category }}</p>

            <div class="metric-grid">
              <div><strong>{{ selected.totalMessages }}</strong><span>Messages</span></div>
              <div><strong>{{ formatPercent(selected.unreadRatio) }}</strong><span>Unread</span></div>
            </div>

            <h4>Addresses</h4>
            <ul class="address-list">
              <li v-for="address in selected.exactAddresses" :key="address">{{ address }}</li>
            </ul>

            <h4>Recent messages</h4>
            <p v-if="loadingMessages" class="help-text" role="status">Loading message previews…</p>
            <p v-else-if="messagePreviews.length === 0" class="help-text">
              No indexed messages found for this sender group.
            </p>
            <ul v-else class="message-list">
              <li v-for="message in messagePreviews" :key="`${message.senderAddress}-${message.uid}`">
                <div class="message-meta">
                  <time>{{ formatDate(message.receivedAt) }}</time>
                  <span v-if="message.unread" class="unread-badge">Unread</span>
                </div>
                <strong>{{ message.subject || '(No subject)' }}</strong>
                <small>{{ message.senderAddress }}</small>
                <span v-if="message.sensitiveTerms.length" class="sensitive-badge">
                  Review: {{ message.sensitiveTerms.join(', ') }}
                </span>
              </li>
            </ul>

            <h4>Disposition</h4>
            <div class="action-grid">
              <button :disabled="savingDisposition" @click="setDisposition(selected, 'KEEP')">Keep</button>
              <button :disabled="savingDisposition" @click="setDisposition(selected, 'ARCHIVE')">Archive</button>
              <button class="danger" :disabled="savingDisposition" @click="setDisposition(selected, 'TRASH')">Trash</button>
              <button :disabled="savingDisposition" @click="setDisposition(selected, 'UNSUBSCRIBE')">Unsubscribe</button>
              <button :disabled="savingDisposition" @click="setDisposition(selected, 'BLOCK')">Block</button>
              <button :disabled="savingDisposition" @click="setDisposition(selected, 'PENDING')">Clear choice</button>
            </div>
            <p class="help-text">Previews show indexed headers only. Choices are saved locally and do not change your mailbox.</p>
          </aside>
        </div>
      </template>
    </main>
  </div>
</template>
