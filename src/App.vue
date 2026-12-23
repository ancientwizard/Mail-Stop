<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import FilingRules from './components/FilingRules.vue'

type Disposition = 'PENDING' | 'KEEP' | 'ARCHIVE' | 'TRASH' | 'UNSUBSCRIBE' | 'BLOCK'
type DispositionStatus = 'NONE' | 'QUEUED' | 'PARTIAL' | 'APPLIED'
type SenderIdentityLabel = 'PERSON' | 'ORGANIZATION'
type SenderSectorLabel =
  | 'GOVERNMENT'
  | 'HEALTHCARE'
  | 'LEGAL'
  | 'EDUCATION'
  | 'FINANCIAL'
  | 'SALES_MARKETING'
  | 'TRAVEL'
  | 'INSURANCE'
  | 'DINING'
  | 'EMPLOYMENT'
type SenderRelationshipLabel = 'KNOWN_CONTACT' | 'PERSONAL_CORRESPONDENCE'
type SenderBehaviorLabel = 'BULK' | 'NEWSLETTER' | 'TRANSACTIONAL' | 'REVIEW' | 'SPAM_SUSPICIOUS'
type SenderViewFilter = 'ALL' | 'REVIEW' | Disposition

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
  displayName: string
  suggestedDisplayName: string
  displayNameManual: boolean
  identityLabels: SenderIdentityLabel[]
  suggestedIdentityLabels: SenderIdentityLabel[]
  identityLabelsManual: boolean
  sectorLabels: SenderSectorLabel[]
  suggestedSectorLabels: SenderSectorLabel[]
  sectorLabelsManual: boolean
  relationshipLabels: SenderRelationshipLabel[]
  suggestedRelationshipLabels: SenderRelationshipLabel[]
  relationshipLabelsManual: boolean
  behaviorLabels: SenderBehaviorLabel[]
  suggestedBehaviorLabels: SenderBehaviorLabel[]
  behaviorLabelsManual: boolean
  disposition: Disposition
  dispositionStatus: DispositionStatus
  trashRetentionWeeks: number
}

interface MessagePreview {
  folder: string
  uid: number
  messageId: string | null
  senderAddress: string
  subject: string
  receivedAt: string | null
  unread: boolean
  sensitiveTerms: string[]
  listId: string | null
  listUnsubscribe: string | null
  precedence: string | null
}

interface MessageContentPreview {
  distillation: {
    visibleContent: {
      text: string
      mode: 'verbatim' | 'condensed'
      truncated: boolean
    }
    quotedHistoryRemoved: boolean
  } | null
  html: string
}

type PreviewDisposition = 'ARCHIVE' | 'TRASH' | 'UNSUBSCRIBE' | 'BLOCK'

interface ActionPreviewGroup {
  rootDomain: string
  displayName: string
  exactAddresses: string[]
  disposition: PreviewDisposition
  dispositionStatus: 'QUEUED' | 'PARTIAL'
  trashRetentionWeeks: number
  indexedMessageCount: number
  unreadMessageCount: number
  messagesToArchive: number
  messagesToTrash: number
  retainedMessageCount: number
  protectedMessageCount: number
  protectedTerms: string[]
  hasListUnsubscribe: boolean
}

interface ActionPreview {
  generatedAt: string
  lastIndexedAt: string | null
  totalSenderGroupCount: number
  totalIndexedMessageCount: number
  queuedSenderGroupCount: number
  pendingSenderGroupCount: number
  keptSenderGroupCount: number
  partiallyAppliedSenderGroupCount: number
  appliedSenderGroupCount: number
  unsupportedSenderGroupCount: number
  archiveMessageCount: number
  trashMessageCount: number
  protectedMessageCount: number
  manualBlockSenderGroupCount: number
  manualUnsubscribeSenderGroupCount: number
  senderGroupsWithoutIndexedMessages: number
  groups: ActionPreviewGroup[]
}

const projects = ref<AccountProject[]>([])
const activePage = ref<'review' | 'filing'>('review')
const selectedProject = ref('')
const senders = ref<SenderRow[]>([])
const selected = ref<SenderRow | null>(null)
const messagePreviews = ref<MessagePreview[]>([])
const selectedMessage = ref<MessagePreview | null>(null)
const messageContentPreview = ref<MessageContentPreview | null>(null)
const filter = ref<'ALL' | 'SAFE' | 'BULK'>('ALL')
const senderViewFilter = ref<SenderViewFilter>('ALL')
const loadingProjects = ref(true)
const loadingSenders = ref(false)
const loadingMessages = ref(false)
const loadingMessageContent = ref(false)
const savingDisposition = ref(false)
const savingTags = ref(false)
const showBlockReport = ref(false)
const showActionPreview = ref(false)
const loadingActionPreview = ref(false)
const actionPreview = ref<ActionPreview | null>(null)
const draftDisplayName = ref('')
const displayNameEdited = ref(false)
const draftIdentityLabels = ref<SenderIdentityLabel[]>([])
const draftSectorLabels = ref<SenderSectorLabel[]>([])
const draftRelationshipLabels = ref<SenderRelationshipLabel[]>([])
const draftBehaviorLabels = ref<SenderBehaviorLabel[]>([])
const draftTrashRetentionWeeks = ref(0)
const identityOptions: Array<{ value: SenderIdentityLabel; label: string }> = [
  { value: 'PERSON', label: 'Person' },
  { value: 'ORGANIZATION', label: 'Organization' }
]
const sectorOptions: Array<{ value: SenderSectorLabel; label: string }> = [
  { value: 'GOVERNMENT', label: 'Government' },
  { value: 'HEALTHCARE', label: 'Healthcare' },
  { value: 'LEGAL', label: 'Legal' },
  { value: 'EDUCATION', label: 'Education' },
  { value: 'FINANCIAL', label: 'Financial' },
  { value: 'SALES_MARKETING', label: 'Sales / marketing' },
  { value: 'TRAVEL', label: 'Travel' },
  { value: 'INSURANCE', label: 'Insurance' },
  { value: 'DINING', label: 'Dining' },
  { value: 'EMPLOYMENT', label: 'Employment' }
]
const senderViewOptions: Array<{ value: SenderViewFilter; label: string }> = [
  { value: 'ALL', label: 'All sender groups' },
  { value: 'PENDING', label: 'Disposition: Pending' },
  { value: 'KEEP', label: 'Disposition: Keep' },
  { value: 'ARCHIVE', label: 'Disposition: Archive' },
  { value: 'TRASH', label: 'Disposition: Trash' },
  { value: 'UNSUBSCRIBE', label: 'Disposition: Unsubscribe' },
  { value: 'BLOCK', label: 'Disposition: Block' },
  { value: 'REVIEW', label: 'Tag: Review (look again)' }
]
const relationshipOptions: Array<{ value: SenderRelationshipLabel; label: string }> = [
  { value: 'KNOWN_CONTACT', label: 'Known contact' },
  { value: 'PERSONAL_CORRESPONDENCE', label: 'Personal correspondence' }
]
const behaviorOptions: Array<{ value: SenderBehaviorLabel; label: string }> = [
  { value: 'BULK', label: 'Bulk' },
  { value: 'NEWSLETTER', label: 'Newsletter / promotion' },
  { value: 'TRANSACTIONAL', label: 'Transactional' },
  { value: 'REVIEW', label: 'Review' },
  { value: 'SPAM_SUSPICIOUS', label: 'Spam / suspicious' }
]
const trashRetentionOptions = [
  { weeks: 0, label: '0 weeks (immediate)' },
  { weeks: 2, label: '2 weeks' },
  { weeks: 4, label: '4 weeks' },
  { weeks: 6, label: '6 weeks' },
  { weeks: 8, label: '8 weeks' },
]
const apiError = ref('')
const messagePreviewError = ref('')
let senderLoadId = 0
let messageLoadId = 0
let messageContentLoadId = 0

const selectedAccount = computed(() =>
  projects.value.find((project) => project.name === selectedProject.value) ?? null
)
const queuedCount = computed(() =>
  senders.value.filter((sender) =>
    sender.dispositionStatus === 'QUEUED' || sender.dispositionStatus === 'PARTIAL'
  ).length
)
const blockedSenders = computed(() =>
  senders.value.filter((sender) => sender.disposition === 'BLOCK')
)
const blockedAddressCount = computed(() =>
  blockedSenders.value.reduce((count, sender) => count + sender.exactAddresses.length, 0)
)
const blockedMessageCount = computed(() =>
  blockedSenders.value.reduce((count, sender) => count + sender.totalMessages, 0)
)

const visibleSenders = computed(() => {
  return senders.value.filter((sender) => {
    const matchesGroup = filter.value === 'ALL'
      || (filter.value === 'SAFE'
        && sender.identityLabels.includes('PERSON')
        && sender.relationshipLabels.includes('KNOWN_CONTACT'))
      || (filter.value === 'BULK'
        && (sender.identityLabels.includes('ORGANIZATION')
          || sender.behaviorLabels.includes('BULK')))
    const matchesView = senderViewFilter.value === 'ALL'
      || (senderViewFilter.value === 'REVIEW'
        ? sender.behaviorLabels.includes('REVIEW')
        : sender.disposition === senderViewFilter.value)
    return matchesGroup && matchesView
  })
})

watch(selected, (sender) => {
  draftDisplayName.value = sender?.displayName ?? ''
  displayNameEdited.value = false
  draftIdentityLabels.value = [...(sender?.identityLabels ?? [])]
  draftSectorLabels.value = [...(sender?.sectorLabels ?? [])]
  draftRelationshipLabels.value = [...(sender?.relationshipLabels ?? [])]
  draftBehaviorLabels.value = [...(sender?.behaviorLabels ?? [])]
  draftTrashRetentionWeeks.value = sender?.trashRetentionWeeks ?? 0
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
  closeMessagePreview()
  selected.value = null
  senders.value = []
  messagePreviews.value = []
  loadingMessages.value = false
  apiError.value = ''
  showActionPreview.value = false
  actionPreview.value = null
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
  closeMessagePreview()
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
      `/api/${encodeURIComponent(selectedProject.value)}/senders/${encodeURIComponent(sender.rootDomain)}/messages?limit=50`
    )
    if (loadId === messageLoadId) messagePreviews.value = previews
  } catch (error) {
    if (loadId === messageLoadId) apiError.value = getErrorMessage(error)
  } finally {
    if (loadId === messageLoadId) loadingMessages.value = false
  }
}

async function openMessagePreview(message: MessagePreview): Promise<void> {
  const loadId = ++messageContentLoadId
  selectedMessage.value = message
  messageContentPreview.value = null
  messagePreviewError.value = ''
  loadingMessageContent.value = true

  try {
    const preview = await requestJson<MessageContentPreview>(
      `/api/${encodeURIComponent(selectedProject.value)}/message-preview`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder: message.folder, uid: message.uid })
      }
    )
    if (loadId === messageContentLoadId) messageContentPreview.value = preview
  } catch (error) {
    if (loadId === messageContentLoadId) messagePreviewError.value = getErrorMessage(error)
  } finally {
    if (loadId === messageContentLoadId) loadingMessageContent.value = false
  }
}

function closeMessagePreview(): void {
  messageContentLoadId += 1
  selectedMessage.value = null
  messageContentPreview.value = null
  messagePreviewError.value = ''
  loadingMessageContent.value = false
}

function switchPage(page: 'review' | 'filing'): void {
  if (page === 'filing') closeMessagePreview()
  activePage.value = page
}

async function setDisposition(
  sender: SenderRow,
  disposition: Disposition,
  trashRetentionWeeks?: number
): Promise<void> {
  if (!selectedProject.value) return
  savingDisposition.value = true
  apiError.value = ''
  const retentionWeeks = disposition === 'TRASH'
    ? trashRetentionWeeks ?? draftTrashRetentionWeeks.value
    : undefined

  try {
    const result = await requestJson<{
      senderKey: string
      disposition: Disposition
      queued: boolean
      trashRetentionWeeks: number
    }>(
      `/api/${encodeURIComponent(selectedProject.value)}/disposition`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          senderKey: sender.rootDomain,
          disposition,
          ...(retentionWeeks === undefined ? {} : { trashRetentionWeeks: retentionWeeks })
        })
      }
    )
    sender.disposition = disposition
    sender.trashRetentionWeeks = result.trashRetentionWeeks
    draftTrashRetentionWeeks.value = result.trashRetentionWeeks
    sender.dispositionStatus = disposition === 'PENDING' || disposition === 'KEEP'
      ? 'NONE'
      : 'QUEUED'
    actionPreview.value = null
    showActionPreview.value = false
  } catch (error) {
    apiError.value = getErrorMessage(error)
  } finally {
    savingDisposition.value = false
  }
}

function saveTrashRetention(sender: SenderRow): void {
  if (sender.disposition === 'TRASH') {
    void setDisposition(sender, 'TRASH', draftTrashRetentionWeeks.value)
  }
}

function toggleBlockReport(): void {
  showBlockReport.value = !showBlockReport.value
  if (showBlockReport.value) showActionPreview.value = false
}

async function toggleActionPreview(): Promise<void> {
  if (showActionPreview.value) {
    showActionPreview.value = false
    return
  }
  showBlockReport.value = false
  actionPreview.value = null
  await refreshActionPreview()
  if (actionPreview.value) showActionPreview.value = true
}

async function refreshActionPreview(): Promise<void> {
  if (!selectedProject.value) return
  loadingActionPreview.value = true
  apiError.value = ''
  try {
    actionPreview.value = await requestJson<ActionPreview>(
      `/api/${encodeURIComponent(selectedProject.value)}/action-preview`
    )
  } catch (error) {
    apiError.value = getErrorMessage(error)
  } finally {
    loadingActionPreview.value = false
  }
}

async function saveTags(sender: SenderRow, useSuggestions = false): Promise<void> {
  if (!selectedProject.value) return
  savingTags.value = true
  apiError.value = ''

  try {
    const updated = await requestJson<SenderRow>(
      `/api/${encodeURIComponent(selectedProject.value)}/tags`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          senderKey: sender.rootDomain,
          displayName: useSuggestions
            ? null
            : displayNameEdited.value
              ? draftDisplayName.value.trim()
              : undefined,
          identityLabels: useSuggestions ? null : draftIdentityLabels.value,
          sectorLabels: useSuggestions ? null : draftSectorLabels.value,
          relationshipLabels: useSuggestions ? null : draftRelationshipLabels.value,
          behaviorLabels: useSuggestions ? null : draftBehaviorLabels.value
        })
      }
    )
    Object.assign(sender, updated)
    draftDisplayName.value = updated.displayName
    displayNameEdited.value = false
    draftIdentityLabels.value = [...updated.identityLabels]
    draftSectorLabels.value = [...updated.sectorLabels]
    draftRelationshipLabels.value = [...updated.relationshipLabels]
    draftBehaviorLabels.value = [...updated.behaviorLabels]
  } catch (error) {
    apiError.value = getErrorMessage(error)
  } finally {
    savingTags.value = false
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

function formatSenderTags(sender: SenderRow): string {
  const labels = [
    ...sender.identityLabels,
    ...sender.sectorLabels,
    ...sender.relationshipLabels,
    ...sender.behaviorLabels
  ]
  return labels.length ? labels.map(formatTagLabel).join(' · ') : 'No tags'
}

function formatTagLabel(value: string): string {
  return value.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
}

function getPreviewOperation(disposition: PreviewDisposition): string {
  switch (disposition) {
    case 'ARCHIVE':
      return 'Move eligible indexed messages to Archive'
    case 'TRASH':
      return 'Move eligible indexed messages to Trash'
    case 'BLOCK':
      return 'Move eligible indexed messages to Trash; add provider block manually'
    case 'UNSUBSCRIBE':
      return 'Unsubscribe manually; messages remain unchanged'
  }
}

function getMessagesToMove(group: ActionPreviewGroup): number {
  return group.messagesToArchive + group.messagesToTrash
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

    <main :class="{ 'filing-workspace-main': activePage === 'filing' && Boolean(selectedProject) }">
      <nav class="workspace-tabs" aria-label="Workspace pages">
        <button
          type="button"
          :class="{ active: activePage === 'review' }"
          :aria-current="activePage === 'review' ? 'page' : undefined"
          @click="switchPage('review')"
        >
          Sender review
        </button>
        <button
          type="button"
          :class="{ active: activePage === 'filing' }"
          :aria-current="activePage === 'filing' ? 'page' : undefined"
          @click="switchPage('filing')"
        >
          Filing rules
        </button>
      </nav>
      <section v-show="activePage === 'review'" class="review-page">
      <section class="summary">
        <div>
          <p class="eyebrow">Review queue</p>
          <h2>Sender groups</h2>
          <p class="result-count" role="status">
            Showing {{ visibleSenders.length }} of {{ senders.length }} sender groups
          </p>
        </div>
        <div class="summary-actions">
          <span>{{ queuedCount }} queued · {{ senders.filter((sender) => sender.dispositionStatus === 'APPLIED').length }} applied</span>
          <button
            v-if="selectedProject"
            class="btn btn-outline-secondary btn-sm"
            :aria-expanded="showBlockReport"
            aria-controls="block-report"
            @click="toggleBlockReport"
          >
            Manual block report ({{ blockedSenders.length }})
          </button>
          <button
            v-if="selectedProject"
            class="btn btn-outline-primary btn-sm"
            :aria-expanded="showActionPreview"
            aria-controls="action-preview"
            :disabled="loadingActionPreview"
            @click="toggleActionPreview"
          >
            {{ loadingActionPreview ? 'Loading preview…' : 'Preview queued actions' }}
          </button>
          <button class="btn btn-primary" disabled title="Live actions run only through the guarded CLI command">
            Live execution via CLI only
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
        <section
          v-if="showBlockReport"
          id="block-report"
          class="block-report"
          aria-labelledby="block-report-title"
        >
          <div class="block-report-heading">
            <div>
              <p class="eyebrow">Provider action needed</p>
              <h2 id="block-report-title">Manual block report</h2>
            </div>
            <button class="btn btn-outline-secondary btn-sm" @click="showBlockReport = false">
              Close report
            </button>
          </div>
          <p>
            Add these sender addresses to your provider’s block list manually.
            Mail-Stop does not contact the provider to block them. BLOCK moves eligible existing
            messages to Trash when explicitly executed from the CLI; provider blocking remains manual.
          </p>
          <p class="block-report-count">
            {{ blockedSenders.length }} sender groups · {{ blockedAddressCount }} addresses ·
            {{ blockedMessageCount }} indexed messages
          </p>
          <p v-if="blockedSenders.length === 0" class="help-text">
            No sender groups are currently marked BLOCK.
          </p>
          <ul v-else class="block-report-list">
            <li v-for="sender in blockedSenders" :key="sender.rootDomain">
              <div class="block-report-sender">
                <strong>{{ sender.displayName }}</strong>
                <span>
                  {{ sender.rootDomain }} · {{ sender.totalMessages }} indexed messages ·
                  {{ sender.dispositionStatus }}
                </span>
              </div>
              <ul class="block-report-addresses">
                <li v-for="address in sender.exactAddresses" :key="address">{{ address }}</li>
              </ul>
            </li>
          </ul>
        </section>

        <section
          v-if="showActionPreview && actionPreview"
          id="action-preview"
          class="action-preview"
          aria-labelledby="action-preview-title"
        >
          <div class="action-preview-heading">
            <div>
              <p class="eyebrow">Read-only dry run</p>
              <h2 id="action-preview-title">Queued action preview</h2>
            </div>
            <div class="action-preview-controls">
              <button
                class="btn btn-outline-secondary btn-sm"
                :disabled="loadingActionPreview"
                @click="refreshActionPreview"
              >
                {{ loadingActionPreview ? 'Refreshing…' : 'Refresh preview' }}
              </button>
              <button class="btn btn-outline-secondary btn-sm" @click="showActionPreview = false">
                Close preview
              </button>
            </div>
          </div>
          <p>
            This preview reads the local index only and makes no mailbox or provider changes.
            Counts cover indexed message records, not mail that has not been analyzed.
            Sensitive-term messages are excluded from Archive and Trash, including BLOCK-to-Trash.
            Unsubscribe and provider blocking remain manual.
          </p>
          <p class="action-preview-freshness">
            Generated {{ formatDate(actionPreview.generatedAt) }} ·
            Last index update {{
              actionPreview.lastIndexedAt ? formatDate(actionPreview.lastIndexedAt) : 'not recorded'
            }}
          </p>
          <div class="action-preview-summary">
            <div><strong>{{ actionPreview.totalIndexedMessageCount }}</strong><span>Indexed records</span></div>
            <div><strong>{{ actionPreview.queuedSenderGroupCount }}</strong><span>Action groups</span></div>
            <div><strong>{{ actionPreview.archiveMessageCount }}</strong><span>To Archive</span></div>
            <div><strong>{{ actionPreview.trashMessageCount }}</strong><span>To Trash</span></div>
            <div><strong>{{ actionPreview.protectedMessageCount }}</strong><span>Protected / excluded</span></div>
            <div><strong>{{ actionPreview.pendingSenderGroupCount }}</strong><span>Pending, no action</span></div>
            <div><strong>{{ actionPreview.keptSenderGroupCount }}</strong><span>Kept, excluded</span></div>
            <div><strong>{{ actionPreview.partiallyAppliedSenderGroupCount }}</strong><span>Partially applied</span></div>
            <div><strong>{{ actionPreview.appliedSenderGroupCount }}</strong><span>Already applied</span></div>
            <div><strong>{{ actionPreview.manualBlockSenderGroupCount }}</strong><span>Manual block entries</span></div>
            <div><strong>{{ actionPreview.manualUnsubscribeSenderGroupCount }}</strong><span>Manual unsubscribe</span></div>
          </div>
          <p v-if="actionPreview.unsupportedSenderGroupCount > 0" class="notice error">
            {{ actionPreview.unsupportedSenderGroupCount }} sender groups have dispositions this preview does not recognize.
          </p>
          <p v-if="actionPreview.senderGroupsWithoutIndexedMessages > 0" class="help-text">
            {{ actionPreview.senderGroupsWithoutIndexedMessages }} queued sender groups have no indexed messages.
          </p>
          <p v-if="actionPreview.groups.length === 0" class="help-text">
            No actionable dispositions are queued.
          </p>
          <ul v-else class="action-preview-list">
            <li v-for="group in actionPreview.groups" :key="group.rootDomain">
              <div class="action-preview-sender">
                <strong>{{ group.displayName }}</strong>
                <span>{{ group.rootDomain }} · {{ group.disposition }} · {{ group.dispositionStatus }}</span>
                <span>{{ getPreviewOperation(group.disposition) }}</span>
              </div>
              <div class="action-preview-details">
                <span>
                  {{ group.indexedMessageCount }} indexed · {{ group.unreadMessageCount }} unread ·
                  {{ getMessagesToMove(group) }} to move · {{ group.protectedMessageCount }} protected
                </span>
                <span v-if="group.disposition === 'TRASH'">
                  Trash threshold: {{ group.trashRetentionWeeks }} weeks ·
                  {{ group.retainedMessageCount }} waiting or undated
                </span>
                <span v-if="group.disposition === 'UNSUBSCRIBE'">
                  {{ group.hasListUnsubscribe ? 'List-Unsubscribe header found' : 'No List-Unsubscribe header indexed' }}
                </span>
                <span v-if="group.protectedTerms.length" class="protected-terms">
                  Protected terms: {{ group.protectedTerms.join(', ') }}
                </span>
                <ul class="action-preview-addresses">
                  <li v-for="address in group.exactAddresses" :key="address">{{ address }}</li>
                </ul>
              </div>
            </li>
          </ul>
          <p class="help-text">
            This is a review preview only. Live TRASH and BLOCK-to-TRASH actions are available from the guarded CLI command.
          </p>
        </section>

        <nav class="filters" aria-label="Sender filters">
          <button class="btn btn-outline-primary btn-sm" :class="{ active: filter === 'ALL' }" @click="filter = 'ALL'">All</button>
          <button class="btn btn-outline-primary btn-sm" :class="{ active: filter === 'BULK' }" @click="filter = 'BULK'">Bulk / organization</button>
          <button class="btn btn-outline-primary btn-sm" :class="{ active: filter === 'SAFE' }" @click="filter = 'SAFE'">Safe / individual</button>
          <label class="filter-field">
            <span>Show</span>
            <select v-model="senderViewFilter" aria-label="Filter by disposition or tag">
              <option v-for="option in senderViewOptions" :key="option.value" :value="option.value">
                {{ option.label }}
              </option>
            </select>
          </label>
          <button class="btn btn-outline-secondary btn-sm refresh-button" :disabled="loadingSenders" @click="loadSenders">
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
                <strong>{{ sender.displayName }}</strong>
                <small>{{ sender.rootDomain }} · {{ formatSenderTags(sender) }}</small>
              </span>
              <span>{{ sender.totalMessages }}</span>
              <span>
                {{ sender.unreadMessages }}
                <small>{{ formatPercent(sender.unreadRatio) }}</small>
              </span>
              <span class="disposition" :class="sender.disposition.toLowerCase()">
                {{ sender.disposition }}
                <small v-if="sender.dispositionStatus !== 'NONE'">{{ sender.dispositionStatus }}</small>
              </span>
            </button>
            <p v-if="visibleSenders.length === 0" class="table-empty">
              No sender groups match this filter.
              <template v-if="filter === 'SAFE'">
                Analyze your provider’s Sent folder with
                <code>--sent-mail --reprocess</code>; Mail-Stop will find its IMAP path.
              </template>
            </p>
          </section>

          <aside v-if="selected" class="details">
            <p class="eyebrow">Selected sender / organization</p>
            <h3>{{ selected.displayName }}</h3>
            <p class="category">{{ selected.rootDomain }} · {{ formatSenderTags(selected) }}</p>

            <div class="metric-grid">
              <div><strong>{{ selected.totalMessages }}</strong><span>Messages</span></div>
              <div><strong>{{ formatPercent(selected.unreadRatio) }}</strong><span>Unread</span></div>
            </div>

            <h4>Addresses</h4>
            <ul class="address-list">
              <li v-for="address in selected.exactAddresses" :key="address">{{ address }}</li>
            </ul>

            <h4>Recent messages (up to 50)</h4>
            <p v-if="loadingMessages" class="help-text" role="status">Loading message previews…</p>
            <p v-else-if="messagePreviews.length === 0" class="help-text">
              No indexed messages found for this sender group.
            </p>
            <ul v-else class="message-list">
              <li v-for="message in messagePreviews" :key="`${message.folder}-${message.uid}`">
                <button
                  type="button"
                  class="message-preview-trigger"
                  :aria-label="`Inspect email from ${message.senderAddress}: ${message.subject || 'No subject'}`"
                  @click="openMessagePreview(message)"
                >
                  <div class="message-meta">
                    <time>{{ formatDate(message.receivedAt) }}</time>
                    <span v-if="message.unread" class="unread-badge">Unread</span>
                  </div>
                  <strong>{{ message.subject || '(No subject)' }}</strong>
                  <small>{{ message.senderAddress }}</small>
                  <small v-if="message.listId">List-ID: {{ message.listId }}</small>
                  <small v-if="message.precedence">Precedence: {{ message.precedence }}</small>
                  <small v-if="message.listUnsubscribe">List-Unsubscribe header present</small>
                  <span v-if="message.sensitiveTerms.length" class="sensitive-badge">
                    Review: {{ message.sensitiveTerms.join(', ') }}
                  </span>
                  <small class="message-preview-hint">Click to inspect headers and message</small>
                </button>
              </li>
            </ul>

            <h4>Disposition</h4>
            <p v-if="selected.dispositionStatus !== 'NONE'" class="help-text">
              Mail action status: {{ selected.dispositionStatus }}.
            </p>
            <label v-if="selected.disposition === 'TRASH'" class="tag-field trash-retention-field">
              <span>Trash messages after (expiration)</span>
              <select
                v-model.number="draftTrashRetentionWeeks"
                :disabled="savingDisposition"
                @change="saveTrashRetention(selected)"
              >
                <option
                  v-for="option in trashRetentionOptions"
                  :key="option.weeks"
                  :value="option.weeks"
                >
                  {{ option.label }}
                </option>
              </select>
            </label>
            <p v-if="selected.disposition === 'TRASH'" class="help-text trash-retention-help">
              Messages younger than this stay in the mailbox and become eligible later. Undated messages are kept.
            </p>
            <div class="action-grid">
              <button class="btn btn-outline-success btn-sm" :class="{ active: selected.disposition === 'KEEP' }" :aria-pressed="selected.disposition === 'KEEP'" :disabled="savingDisposition" @click="setDisposition(selected, 'KEEP')">Keep</button>
              <button class="btn btn-outline-primary btn-sm" :class="{ active: selected.disposition === 'ARCHIVE' }" :aria-pressed="selected.disposition === 'ARCHIVE'" :disabled="savingDisposition" @click="setDisposition(selected, 'ARCHIVE')">Archive</button>
              <button class="btn btn-outline-danger btn-sm" :class="{ active: selected.disposition === 'TRASH' }" :aria-pressed="selected.disposition === 'TRASH'" :disabled="savingDisposition" @click="setDisposition(selected, 'TRASH')">Trash</button>
              <button class="btn btn-outline-warning btn-sm" :class="{ active: selected.disposition === 'UNSUBSCRIBE' }" :aria-pressed="selected.disposition === 'UNSUBSCRIBE'" :disabled="savingDisposition" @click="setDisposition(selected, 'UNSUBSCRIBE')">Unsubscribe</button>
              <button class="btn btn-outline-secondary btn-sm" :class="{ active: selected.disposition === 'BLOCK' }" :aria-pressed="selected.disposition === 'BLOCK'" :disabled="savingDisposition" @click="setDisposition(selected, 'BLOCK')">Block</button>
              <button class="btn btn-outline-secondary btn-sm" :class="{ active: selected.disposition === 'PENDING' }" :aria-pressed="selected.disposition === 'PENDING'" :disabled="savingDisposition" @click="setDisposition(selected, 'PENDING')">Clear choice</button>
            </div>
            <h4>Sender tags</h4>
            <label class="tag-field">
              <span>Sender / organization name</span>
              <input
                v-model="draftDisplayName"
                class="form-control form-control-sm"
                type="text"
                maxlength="120"
                required
                :disabled="savingTags"
                @input="displayNameEdited = true"
              >
            </label>
            <fieldset class="tag-group" :disabled="savingTags">
              <legend>Identity / affiliation</legend>
              <label v-for="option in identityOptions" :key="option.value" class="tag-choice">
                <input v-model="draftIdentityLabels" type="checkbox" :value="option.value">
                <span>{{ option.label }}</span>
              </label>
            </fieldset>
            <fieldset class="tag-group" :disabled="savingTags">
              <legend>Sector</legend>
              <label v-for="option in sectorOptions" :key="option.value" class="tag-choice">
                <input v-model="draftSectorLabels" type="checkbox" :value="option.value">
                <span>{{ option.label }}</span>
              </label>
            </fieldset>
            <fieldset class="tag-group" :disabled="savingTags">
              <legend>Relationship</legend>
              <label v-for="option in relationshipOptions" :key="option.value" class="tag-choice">
                <input v-model="draftRelationshipLabels" type="checkbox" :value="option.value">
                <span>{{ option.label }}</span>
              </label>
            </fieldset>
            <fieldset class="tag-group" :disabled="savingTags">
              <legend>Behavior / risk</legend>
              <label v-for="option in behaviorOptions" :key="option.value" class="tag-choice">
                <input v-model="draftBehaviorLabels" type="checkbox" :value="option.value">
                <span>{{ option.label }}</span>
              </label>
            </fieldset>
            <p class="help-text">
              Current suggestions: {{ selected.suggestedDisplayName }} ·
              {{ [...selected.suggestedIdentityLabels, ...selected.suggestedSectorLabels, ...selected.suggestedRelationshipLabels, ...selected.suggestedBehaviorLabels].map(formatTagLabel).join(' · ') || 'No tags' }}.
              Saved choices override future analysis.
            </p>
            <div class="tag-actions">
              <button class="btn btn-primary btn-sm" :disabled="savingTags || !draftDisplayName.trim()" @click="saveTags(selected)">Save tags</button>
              <button class="btn btn-outline-secondary btn-sm" :disabled="savingTags" @click="saveTags(selected, true)">Use suggestions</button>
            </div>
            <p class="help-text">Previews show indexed headers. Analysis checks a bounded text sample locally and never stores message bodies; choices do not change your mailbox.</p>
          </aside>
        </div>
      </template>
      </section>
      <FilingRules v-if="activePage === 'filing'" :project="selectedProject" />
    </main>

    <aside
      v-if="selectedMessage && activePage === 'review'"
      class="message-inspector"
      aria-labelledby="message-inspector-title"
    >
      <div class="message-inspector-heading">
        <div>
          <p class="eyebrow">Saved in the local index</p>
          <h2 id="message-inspector-title">Email distillation</h2>
        </div>
        <button
          type="button"
          class="btn btn-outline-secondary btn-sm"
          aria-label="Close email preview"
          @click="closeMessagePreview"
        >
          Close
        </button>
      </div>
      <div class="message-inspector-content">
        <h3>{{ selectedMessage.subject || '(No subject)' }}</h3>
        <dl class="indexed-message-fields">
          <div><dt>From</dt><dd>{{ selectedMessage.senderAddress }}</dd></div>
          <div v-if="selectedMessage.receivedAt">
            <dt>Received</dt><dd>{{ formatDate(selectedMessage.receivedAt) }}</dd>
          </div>
          <div v-if="selectedMessage.messageId">
            <dt>Message-ID</dt><dd>{{ selectedMessage.messageId }}</dd>
          </div>
          <div v-if="selectedMessage.listId">
            <dt>List-ID</dt><dd>{{ selectedMessage.listId }}</dd>
          </div>
          <div v-if="selectedMessage.listUnsubscribe">
            <dt>List-Unsubscribe</dt><dd>{{ selectedMessage.listUnsubscribe }}</dd>
          </div>
          <div v-if="selectedMessage.precedence">
            <dt>Precedence</dt><dd>{{ selectedMessage.precedence }}</dd>
          </div>
        </dl>

        <p v-if="loadingMessageContent" class="help-text" role="status">
          Fetching this message from IMAP…
        </p>
        <p v-else-if="messagePreviewError" class="notice error" role="alert">
          {{ messagePreviewError }}
        </p>
        <template v-else-if="messageContentPreview">
          <template v-if="messageContentPreview.distillation">
            <p v-if="messageContentPreview.distillation.visibleContent.mode === 'condensed'" class="help-text">
              Long content is condensed using an extractive summary; quoted history is omitted.
            </p>
            <p v-if="messageContentPreview.distillation.visibleContent.truncated" class="help-text">
              The visible content is condensed; open the original email in your mail client for full context.
            </p>
            <div class="email-distillation-preview" v-html="messageContentPreview.html"></div>
          </template>
          <p v-else class="help-text">
            This message has not been distilled yet. Run
            <code>mail-stop analyze {{ selectedProject }} --reprocess</code> to collect content for indexed mail.
          </p>
        </template>
        <p class="help-text">
          The distillation is stored locally with the indexed message. Raw message HTML and image data are not displayed.
        </p>
      </div>
    </aside>
  </div>
</template>
