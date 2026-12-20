<script setup lang="ts">
import { computed, ref } from 'vue'

type Disposition = 'PENDING' | 'KEEP' | 'ARCHIVE' | 'TRASH' | 'UNSUBSCRIBE' | 'BLOCK'

interface SenderRow {
  rootDomain: string
  exactAddresses: string[]
  totalMessages: number
  unreadMessages: number
  unreadRatio: number
  category: string
  disposition: Disposition
}

const senders = ref<SenderRow[]>([
  {
    rootDomain: 'store.com',
    exactAddresses: ['deals@promo.store.com', 'receipts@orders.store.com'],
    totalMessages: 184,
    unreadMessages: 176,
    unreadRatio: 0.956,
    category: 'Organization / Bulk',
    disposition: 'PENDING'
  },
  {
    rootDomain: 'dailynews.example',
    exactAddresses: ['briefing@dailynews.example'],
    totalMessages: 612,
    unreadMessages: 610,
    unreadRatio: 0.997,
    category: 'Newsletter',
    disposition: 'PENDING'
  },
  {
    rootDomain: 'friendfamily.example',
    exactAddresses: ['alex@friendfamily.example'],
    totalMessages: 39,
    unreadMessages: 4,
    unreadRatio: 0.103,
    category: 'Individual / Safe',
    disposition: 'KEEP'
  }
])

const selected = ref<SenderRow | null>(senders.value[0])
const filter = ref<'ALL' | 'SAFE' | 'BULK'>('ALL')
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

function selectSender(sender: SenderRow): void {
  selected.value = sender
}

function setDisposition(sender: SenderRow, disposition: Disposition): void {
  sender.disposition = disposition
  if (selected.value === sender) selected.value = sender
}

function formatPercent(value: number): string {
  return `${Math.round(value * 100)}%`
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
      <button class="account-button">Personal Inbox <span>⌄</span></button>
    </header>

    <main>
      <section class="summary">
        <div>
          <p class="eyebrow">Review queue</p>
          <h2>Sender groups</h2>
        </div>
        <div class="summary-actions">
          <span>{{ queuedCount }} queued</span>
          <button class="primary" :disabled="queuedCount === 0">Review & execute</button>
        </div>
      </section>

      <nav class="filters" aria-label="Sender filters">
        <button :class="{ active: filter === 'ALL' }" @click="filter = 'ALL'">All</button>
        <button :class="{ active: filter === 'BULK' }" @click="filter = 'BULK'">Bulk / organization</button>
        <button :class="{ active: filter === 'SAFE' }" @click="filter = 'SAFE'">Safe / individual</button>
      </nav>

      <div class="workspace">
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

          <h4>Disposition</h4>
          <div class="action-grid">
            <button @click="setDisposition(selected, 'KEEP')">Keep</button>
            <button @click="setDisposition(selected, 'ARCHIVE')">Archive</button>
            <button class="danger" @click="setDisposition(selected, 'TRASH')">Trash</button>
            <button @click="setDisposition(selected, 'UNSUBSCRIBE')">Unsubscribe</button>
            <button @click="setDisposition(selected, 'BLOCK')">Block</button>
          </div>
        </aside>
      </div>
    </main>
  </div>
</template>
