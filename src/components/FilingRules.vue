<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  isFilingDestinationTemplate,
  parseFilingRuleFilters,
  type FilingPreview,
  type FilingRule,
  type FilingRuleDraft,
  type FilingRuleFilter
} from '../domain/FilingRule'

interface EditableFilter {
  id: number
  field: FilingRuleFilter['field']
  operator: FilingRuleFilter['operator']
  mode: 'calendar' | 'relative'
  value: string | number
}

const props = defineProps<{ project: string }>()

const rules = ref<FilingRule[]>([])
const ruleSearch = ref('')
const selectedRuleId = ref<number | null>(null)
const name = ref('')
const filters = ref<EditableFilter[]>([])
const destinationTemplate = ref('Receipts/{YYYY}')
const preview = ref<FilingPreview | null>(null)
const previewPage = ref(1)
const previewAsOf = ref<number | null>(null)
const loadingRules = ref(false)
const savingRule = ref(false)
const deletingRule = ref(false)
const loadingPreview = ref(false)
const rulesError = ref('')
const editorError = ref('')
const previewError = ref('')
const saveMessage = ref('')

let nextFilterId = 1
let previewTimer: ReturnType<typeof setTimeout> | undefined
let rulesRequestId = 0
let previewRequestId = 0

const parsedFilters = computed(() => parseFilingRuleFilters(filters.value))
const filteredRules = computed(() => {
  const search = ruleSearch.value.trim().toLowerCase()
  return search
    ? rules.value.filter((rule) => rule.name.toLowerCase().includes(search))
    : rules.value
})
const filterSummaryText = computed(() =>
  parsedFilters.value ? summarizeFilters(parsedFilters.value) : ''
)
const previewRangeLabel = computed(() => {
  const current = preview.value
  if (!current || current.matchedCount === 0) return ''
  const first = (current.page - 1) * current.pageSize + 1
  const last = Math.min(current.page * current.pageSize, current.matchedCount)
  return `Page ${current.page} of ${current.pageCount} · Showing ${first}–${last} of ${current.matchedCount}`
})
const canSave = computed(() =>
  Boolean(
    props.project
    && name.value.trim()
    && parsedFilters.value
    && isFilingDestinationTemplate(destinationTemplate.value)
    && !savingRule.value
    && !deletingRule.value
  )
)

watch(() => props.project, () => {
  selectedRuleId.value = null
  ruleSearch.value = ''
  name.value = ''
  filters.value = []
  destinationTemplate.value = 'Receipts/{YYYY}'
  preview.value = null
  previewPage.value = 1
  previewAsOf.value = null
  saveMessage.value = ''
  void loadRules()
}, { immediate: true })

watch([filters, destinationTemplate], () => schedulePreview(), { deep: true })

onBeforeUnmount(() => {
  if (previewTimer) clearTimeout(previewTimer)
  previewRequestId += 1
  rulesRequestId += 1
})

async function loadRules(): Promise<void> {
  const requestId = ++rulesRequestId
  rules.value = []
  rulesError.value = ''
  if (!props.project) return

  loadingRules.value = true
  try {
    const loaded = await requestJson<FilingRule[]>(
      `/api/${encodeURIComponent(props.project)}/filing-rules`
    )
    if (requestId === rulesRequestId) rules.value = loaded
  } catch (error) {
    if (requestId === rulesRequestId) rulesError.value = getErrorMessage(error)
  } finally {
    if (requestId === rulesRequestId) loadingRules.value = false
  }
}

function createRule(): void {
  selectedRuleId.value = null
  name.value = ''
  filters.value = [newFilter()]
  destinationTemplate.value = 'Receipts/{YYYY}'
  editorError.value = ''
  saveMessage.value = ''
}

function editRule(rule: FilingRule): void {
  selectedRuleId.value = rule.id
  name.value = rule.name
  filters.value = rule.filters.map((filter) => ({
    id: nextFilterId++,
    ...filter,
    mode: filter.field === 'receivedAt' ? filter.mode : 'calendar',
    value: filter.value
  }))
  destinationTemplate.value = rule.destinationTemplate
  editorError.value = ''
  saveMessage.value = ''
}

function addFilter(): void {
  if (filters.value.length >= 10) return
  filters.value.push(newFilter())
  saveMessage.value = ''
}

function newFilter(): EditableFilter {
  return {
    id: nextFilterId++,
    field: 'sender',
    operator: 'contains',
    mode: 'calendar',
    value: ''
  }
}

function changeFilterField(filter: EditableFilter): void {
  filter.mode = filter.field === 'receivedAt' ? 'relative' : 'calendar'
  filter.operator = filter.field === 'receivedAt' ? 'withinWeeks' : 'contains'
  filter.value = ''
  saveMessage.value = ''
}

function changeDateMode(filter: EditableFilter): void {
  filter.operator = filter.mode === 'relative' ? 'withinWeeks' : 'onOrAfter'
  filter.value = ''
  saveMessage.value = ''
}

function removeFilter(filterId: number): void {
  filters.value = filters.value.filter((filter) => filter.id !== filterId)
  saveMessage.value = ''
}

function schedulePreview(resetPage = true): void {
  if (previewTimer) clearTimeout(previewTimer)
  previewRequestId += 1
  preview.value = null
  previewError.value = ''
  if (resetPage) {
    previewPage.value = 1
    previewAsOf.value = null
  }

  if (!props.project || !parsedFilters.value || !isFilingDestinationTemplate(destinationTemplate.value)) {
    loadingPreview.value = false
    return
  }

  previewTimer = setTimeout(() => {
    void refreshPreview()
  }, 350)
}

async function refreshPreview(): Promise<void> {
  const requestId = previewRequestId
  const parsed = parsedFilters.value
  if (!props.project || !parsed || !isFilingDestinationTemplate(destinationTemplate.value)) return

  loadingPreview.value = true
  previewError.value = ''
  try {
    const result = await requestJson<FilingPreview>(
      `/api/${encodeURIComponent(props.project)}/filing-rules/preview`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filters: parsed,
          destinationTemplate: destinationTemplate.value.trim(),
          page: previewPage.value,
          ...(previewAsOf.value === null ? {} : { asOf: previewAsOf.value })
        })
      }
    )
    if (requestId === previewRequestId) {
      preview.value = result
      previewAsOf.value = Date.parse(result.generatedAt)
    }
  } catch (error) {
    if (requestId === previewRequestId) previewError.value = getErrorMessage(error)
  } finally {
    if (requestId === previewRequestId) loadingPreview.value = false
  }
}

function changePreviewPage(page: number): void {
  if (
    !preview.value
    || page < 1
    || page > preview.value.pageCount
    || page === previewPage.value
  ) return
  previewPage.value = page
  schedulePreview(false)
}

async function saveRule(): Promise<void> {
  const parsed = parsedFilters.value
  if (!canSave.value || !parsed) return

  savingRule.value = true
  editorError.value = ''
  saveMessage.value = ''
  const draft: FilingRuleDraft = {
    name: name.value.trim(),
    filters: parsed,
    destinationTemplate: destinationTemplate.value.trim()
  }
  const isNew = selectedRuleId.value === null
  const endpoint = `/api/${encodeURIComponent(props.project)}/filing-rules`
    + (isNew ? '' : `/${selectedRuleId.value}`)
  try {
    const saved = await requestJson<FilingRule>(endpoint, {
      method: isNew ? 'POST' : 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(draft)
    })
    selectedRuleId.value = saved.id
    rules.value = [
      ...rules.value.filter((rule) => rule.id !== saved.id),
      saved
    ].sort((left, right) => left.name.localeCompare(right.name))
    saveMessage.value = 'Rule saved for this inbox. Preview only; no messages were moved.'
  } catch (error) {
    editorError.value = getErrorMessage(error)
  } finally {
    savingRule.value = false
  }
}

async function deleteRule(): Promise<void> {
  const ruleId = selectedRuleId.value
  if (ruleId === null || deletingRule.value) return
  const selectedRule = rules.value.find((rule) => rule.id === ruleId)
  if (!selectedRule || !window.confirm(`Delete the saved rule "${selectedRule.name}"?`)) return

  deletingRule.value = true
  editorError.value = ''
  try {
    await requestJson<void>(
      `/api/${encodeURIComponent(props.project)}/filing-rules/${ruleId}`,
      { method: 'DELETE' }
    )
    rules.value = rules.value.filter((rule) => rule.id !== ruleId)
    createRule()
  } catch (error) {
    editorError.value = getErrorMessage(error)
  } finally {
    deletingRule.value = false
  }
}

function filterSummary(filter: FilingRuleFilter): string {
  if (filter.field === 'receivedAt') {
    if (filter.mode === 'relative') {
      const age = filter.operator === 'withinWeeks' ? 'within the last' : 'at least'
      return `Received ${age} ${filter.value} weeks`
    }
    const operator = filter.operator === 'onOrAfter' ? 'on or after' : 'on or before'
    return `Received ${operator} ${filter.value}`
  }

  const field = filter.field === 'sender'
    ? 'Sender'
    : filter.field === 'subject' ? 'Subject' : 'Body'
  const operator = filter.operator === 'contains'
    ? 'contains'
    : 'does not contain'
  return `${field} ${operator} "${filter.value}"`
}

function summarizeFilters(filters: FilingRuleFilter[]): string {
  const containsValues = {
    sender: filters
      .filter((filter) => filter.field === 'sender' && filter.operator === 'contains')
      .map((filter) => filter.value),
    subject: filters
      .filter((filter) => filter.field === 'subject' && filter.operator === 'contains')
      .map((filter) => filter.value),
    body: filters
      .filter((filter) => filter.field === 'body' && filter.operator === 'contains')
      .map((filter) => filter.value)
  }
  const summarizedFields = new Set<'sender' | 'subject' | 'body'>()

  return filters.flatMap((filter) => {
    if (filter.field === 'receivedAt' || filter.operator !== 'contains') {
      return [filterSummary(filter)]
    }
    if (summarizedFields.has(filter.field)) return []
    summarizedFields.add(filter.field)
    const values = containsValues[filter.field]
    if (values.length === 1) return [filterSummary(filter)]
    const field = filter.field === 'sender'
      ? 'Sender'
      : filter.field === 'subject' ? 'Subject' : 'Body'
    return [`${field} contains any of (${values.map((value) => `"${value}"`).join(', ')})`]
  }).join(' AND ')
}

function destinationFor(message: FilingPreview['messages'][number]): string {
  return message.destinationFolder ?? 'No date for folder template'
}

function formatDate(value: string | null): string {
  if (!value) return 'Date unavailable'
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? 'Date unavailable' : parsed.toLocaleDateString()
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  if (!response.ok) {
    const body = await response.json() as { error?: string }
    throw new Error(body.error ?? `Request failed (${response.status})`)
  }
  if (response.status === 204) return undefined as T
  return await response.json() as T
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'An unexpected request error occurred'
}
</script>

<template>
  <section class="filing-page" aria-labelledby="filing-page-title">
    <header class="filing-page-heading">
      <div>
        <p class="eyebrow">Message-level organization</p>
        <h2 id="filing-page-title">Filing rules</h2>
        <p class="help-text">
          Build a rule, see which indexed messages it matches, and refine it before using it.
          Repeated “contains” conditions on the same field match any value; other conditions
          must also match.
        </p>
      </div>
      <button class="btn btn-outline-primary" :disabled="!project" @click="createRule">
        New rule
      </button>
    </header>

    <p class="notice filing-safety-note">
      Saving a rule stores its conditions for this inbox. This page is preview-only:
      it does not create folders or move messages.
    </p>

    <div v-if="!project" class="notice empty">
      Select an inbox to create or review its filing rules.
    </div>
    <div v-else class="filing-layout">
      <aside class="saved-rules" aria-labelledby="saved-rules-title">
        <div class="filing-section-heading">
          <h3 id="saved-rules-title">Saved rules</h3>
          <span>{{ filteredRules.length }} / {{ rules.length }}</span>
        </div>
        <label class="saved-rule-search">
          <span class="sr-only">Filter saved rules by name</span>
          <input
            v-model="ruleSearch"
            type="search"
            placeholder="Filter saved rules"
            autocomplete="off"
          >
        </label>
        <p v-if="loadingRules" class="help-text" role="status">Loading saved rules…</p>
        <p v-else-if="rulesError" class="notice error" role="alert">{{ rulesError }}</p>
        <p v-else-if="rules.length === 0" class="help-text">
          No saved rules yet. Create one to see it here.
        </p>
        <p v-else-if="filteredRules.length === 0" class="help-text">
          No saved rules match this filter.
        </p>
        <ul v-else class="saved-rule-list">
          <li v-for="rule in filteredRules" :key="rule.id">
            <button
              class="saved-rule-button"
              :class="{ selected: selectedRuleId === rule.id }"
              :aria-pressed="selectedRuleId === rule.id"
              @click="editRule(rule)"
            >
              <strong>{{ rule.name }}</strong>
              <span>{{ rule.filters.length }} conditions</span>
              <small>{{ rule.destinationTemplate }}</small>
            </button>
          </li>
        </ul>
      </aside>

      <div class="filing-editor">
        <section class="filing-card" aria-labelledby="rule-editor-title">
          <div class="filing-section-heading">
            <div>
              <p class="eyebrow">{{ selectedRuleId === null ? 'New rule' : 'Saved rule' }}</p>
              <h3 id="rule-editor-title">
                {{ selectedRuleId === null ? 'Define the messages to file' : 'Edit filing rule' }}
              </h3>
            </div>
            <button
              v-if="selectedRuleId !== null"
              class="btn btn-outline-danger btn-sm"
              :disabled="deletingRule"
              @click="deleteRule"
            >
              {{ deletingRule ? 'Deleting…' : 'Delete rule' }}
            </button>
          </div>

          <label class="filing-field">
            <span>Rule name</span>
            <input
              v-model="name"
              maxlength="80"
              placeholder="e.g. Tax receipts"
              autocomplete="off"
            >
          </label>

          <div class="filing-conditions-heading">
            <div>
              <h4>Match criteria</h4>
              <p class="help-text">
                Repeated “contains” conditions on the same field match any value.
                All other conditions must match.
              </p>
              <p class="help-text">Text matching ignores case and treats the value as a phrase.</p>
            </div>
            <button
              class="btn btn-outline-secondary btn-sm"
              :disabled="filters.length >= 10"
              @click="addFilter"
            >
              Add condition
            </button>
          </div>

          <div v-if="filters.length === 0" class="notice empty">
            Add at least one condition to preview messages.
          </div>
          <div
            v-for="filter in filters"
            :key="filter.id"
            class="filing-condition"
            :class="{ 'date-condition': filter.field === 'receivedAt' }"
          >
            <label>
              <span class="sr-only">Field</span>
              <select v-model="filter.field" @change="changeFilterField(filter)">
                <option value="sender">Sender</option>
                <option value="subject">Subject</option>
                <option value="body">Body (distilled text)</option>
                <option value="receivedAt">Received date</option>
              </select>
            </label>
            <label v-if="filter.field === 'receivedAt'">
              <span class="sr-only">Date filter mode</span>
              <select v-model="filter.mode" @change="changeDateMode(filter)">
                <option value="calendar">Calendar date</option>
                <option value="relative">Age in weeks</option>
              </select>
            </label>
            <label>
              <span class="sr-only">Match type</span>
              <select v-model="filter.operator">
                <option v-if="filter.field !== 'receivedAt'" value="contains">contains</option>
                <option v-if="filter.field !== 'receivedAt'" value="doesNotContain">does not contain</option>
                <option
                  v-if="filter.field === 'receivedAt' && filter.mode === 'calendar'"
                  value="onOrAfter"
                >
                  on or after
                </option>
                <option
                  v-if="filter.field === 'receivedAt' && filter.mode === 'calendar'"
                  value="onOrBefore"
                >
                  on or before
                </option>
                <option
                  v-if="filter.field === 'receivedAt' && filter.mode === 'relative'"
                  value="withinWeeks"
                >
                  within last
                </option>
                <option
                  v-if="filter.field === 'receivedAt' && filter.mode === 'relative'"
                  value="atLeastWeeksOld"
                >
                  at least
                </option>
              </select>
            </label>
            <label class="filing-condition-value">
              <span class="sr-only">
                {{ filter.field === 'receivedAt' && filter.mode === 'relative' ? 'Weeks' : 'Value' }}
              </span>
              <span class="filing-input-unit">
                <input
                  v-model="filter.value"
                  :type="filter.field === 'receivedAt'
                    ? filter.mode === 'relative' ? 'number' : 'date'
                    : 'text'"
                  :min="filter.field === 'receivedAt' && filter.mode === 'relative' ? 0 : undefined"
                  :step="filter.field === 'receivedAt' && filter.mode === 'relative' ? 1 : undefined"
                  :placeholder="filter.field === 'receivedAt'
                    ? filter.mode === 'relative' ? 'Weeks' : ''
                    : 'Enter text or phrase'"
                  :maxlength="filter.field === 'receivedAt' ? undefined : 200"
                >
                <span v-if="filter.field === 'receivedAt' && filter.mode === 'relative'">weeks</span>
              </span>
            </label>
            <button
              class="btn btn-outline-secondary btn-sm remove-condition"
              :aria-label="`Remove ${filter.field} condition`"
              @click="removeFilter(filter.id)"
            >
              Remove
            </button>
          </div>

          <p class="help-text filing-body-note">
            Body conditions search the saved distilled reader-visible text. Messages need to be
            reprocessed before they can match; messages without a saved distillation never match,
            including “does not contain”.
          </p>

          <label class="filing-field">
            <span>Destination folder template</span>
            <input
              v-model="destinationTemplate"
              maxlength="200"
              placeholder="Receipts/{YYYY}"
              autocomplete="off"
            >
          </label>
          <p class="help-text">
            Use <code>{YYYY}</code> or <code>{YYYY-MM}</code> to preview date-based folder names.
            The preview groups dated matches by destination; undated messages cannot fill a date token.
            Relative received-date filters use the current time, with one week equal to seven days.
          </p>

          <div class="filing-editor-actions">
            <button class="btn btn-primary" :disabled="!canSave" @click="saveRule">
              {{ savingRule ? 'Saving…' : 'Save rule' }}
            </button>
            <span v-if="saveMessage" class="save-message" role="status">{{ saveMessage }}</span>
          </div>
          <p v-if="editorError" class="notice error" role="alert">{{ editorError }}</p>
        </section>

        <section class="filing-card filing-preview" aria-labelledby="filing-preview-title">
          <div class="filing-section-heading">
            <div>
              <p class="eyebrow">Local index only · no mailbox changes</p>
              <h3 id="filing-preview-title">Matching summary</h3>
            </div>
            <span v-if="loadingPreview" role="status">Updating…</span>
          </div>
          <p v-if="previewError" class="notice error" role="alert">{{ previewError }}</p>
          <p v-else-if="!parsedFilters || !isFilingDestinationTemplate(destinationTemplate)" class="help-text">
            Complete all conditions and enter a valid destination template to see matching results.
          </p>
          <p v-else-if="!preview && !loadingPreview" class="help-text">
            Enter a condition value to preview matching indexed messages.
          </p>
          <template v-if="preview">
            <div class="filing-preview-counts">
              <div><strong>{{ preview.matchedCount }}</strong><span>Messages match</span></div>
              <div><strong>{{ preview.unreadCount }}</strong><span>Unread matches</span></div>
              <div v-if="preview.undatedCount > 0">
                <strong>{{ preview.undatedCount }}</strong><span>Cannot resolve date folder</span>
              </div>
            </div>
            <p class="filing-preview-criteria">
              <strong>Current rule:</strong>
              {{ filterSummaryText }}
            </p>
            <div v-if="preview.destinations.length" class="filing-destinations">
              <h4>Preview destination folders</h4>
              <ul>
                <li v-for="destination in preview.destinations" :key="destination.folder">
                  <code>{{ destination.folder }}</code>
                  <span>{{ destination.messageCount }} messages</span>
                </li>
              </ul>
            </div>
            <p v-else-if="preview.matchedCount > 0" class="help-text">
              No dated messages can be assigned to this destination template.
            </p>
            <div class="filing-sample-heading">
              <h4>Matching message examples</h4>
              <span v-if="previewRangeLabel" aria-live="polite">{{ previewRangeLabel }}</span>
            </div>
            <p v-if="preview.messages.length === 0" class="help-text">No messages match these criteria.</p>
            <div v-else class="filing-sample-table-wrap">
              <table class="filing-sample-table">
                <thead>
                  <tr>
                    <th>Sender (id) / subject</th>
                    <th>Received</th>
                    <th>Current folder</th>
                    <th>Preview destination</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="message in preview.messages" :key="`${message.folder}:${message.uid}`">
                    <td>
                      <strong>{{ message.senderAddress }} ({{ message.uid }})</strong>
                      <span>{{ message.subject || '(No subject)' }}</span>
                    </td>
                    <td>{{ formatDate(message.receivedAt) }}</td>
                    <td>{{ message.folder }}</td>
                    <td>{{ destinationFor(message) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <nav
              v-if="preview.pageCount > 1"
              class="filing-sample-pagination"
              aria-label="Matching message examples pages"
            >
              <button
                class="btn btn-outline-secondary btn-sm"
                :disabled="loadingPreview || preview.page <= 1"
                @click="changePreviewPage(preview.page - 1)"
              >
                Previous
              </button>
              <span aria-live="polite">Page {{ preview.page }} of {{ preview.pageCount }}</span>
              <button
                class="btn btn-outline-secondary btn-sm"
                :disabled="loadingPreview || preview.page >= preview.pageCount"
                @click="changePreviewPage(preview.page + 1)"
              >
                Next
              </button>
            </nav>
          </template>
        </section>
      </div>
    </div>
  </section>
</template>
