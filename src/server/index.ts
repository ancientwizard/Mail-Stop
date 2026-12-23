import 'dotenv/config'
import express from 'express'
import { AccountStore } from '../services/AccountStore'
import { collectActionPreview } from '../services/ActionPreview'
import { EmailBodyDistiller } from '../domain/EmailBodyDistiller'
import { isTrashRetentionWeeks, type TrashRetentionWeeks } from '../domain/TrashRetention'
import {
  isFilingDestinationTemplate,
  parseFilingRuleDraft,
  parseFilingRuleFilters
} from '../domain/FilingRule'
import {
  DuplicateFilingRuleNameError,
  FilingRuleRepository
} from '../services/FilingRuleRepository'
import { collectFilingPreview } from '../services/FilingRulePreview'
import { SenderRepository } from '../services/SenderRepository'
import type { Disposition } from '../domain/types'
import type {
  SenderBehaviorLabel,
  SenderIdentityLabel,
  SenderRelationshipLabel,
  SenderSectorLabel
} from '../domain/SenderClassification'

const app = express()
app.use(express.json())

const port = Number(process.env.MAIL_STOP_PORT ?? 3001)
const store = new AccountStore(process.env.MAIL_STOP_PROJECTS_DIR)

app.get('/api/projects', (_request, response) => {
  const projects = store.list().map(({ name, email, provider }) => ({ name, email, provider }))
  response.json(projects)
})

app.get('/api/:project/senders', (request, response) => {
  const project = request.params.project
  if (!isValidProjectName(project)) {
    response.status(400).json({ error: 'Invalid account name' })
    return
  }
  if (!store.exists(project)) {
    response.status(404).json({ error: `Account "${project}" was not found` })
    return
  }

  store.initializeDatabase(project)
  const db = store.openDatabase(project)
  try {
    response.json(new SenderRepository(db).list())
  } finally {
    db.close()
  }
})

app.get('/api/:project/action-preview', (request, response) => {
  const project = request.params.project
  if (!isValidProjectName(project)) {
    response.status(400).json({ error: 'Invalid account name' })
    return
  }
  if (!store.exists(project)) {
    response.status(404).json({ error: `Account "${project}" was not found` })
    return
  }

  store.initializeDatabase(project)
  const db = store.openDatabase(project)
  try {
    response.json(collectActionPreview(db))
  } finally {
    db.close()
  }
})

app.get('/api/:project/filing-rules', (request, response) => {
  const project = request.params.project
  if (!isValidProjectName(project)) {
    response.status(400).json({ error: 'Invalid account name' })
    return
  }
  if (!store.exists(project)) {
    response.status(404).json({ error: `Account "${project}" was not found` })
    return
  }

  store.initializeDatabase(project)
  const db = store.openDatabase(project)
  try {
    response.json(new FilingRuleRepository(db).list())
  } finally {
    db.close()
  }
})

app.post('/api/:project/filing-rules/preview', (request, response) => {
  const project = request.params.project
  if (!isValidProjectName(project)) {
    response.status(400).json({ error: 'Invalid account name' })
    return
  }
  if (!store.exists(project)) {
    response.status(404).json({ error: `Account "${project}" was not found` })
    return
  }

  const body = request.body as {
    filters?: unknown
    destinationTemplate?: unknown
    page?: unknown
    asOf?: unknown
  }
  const filters = parseFilingRuleFilters(body?.filters)
  const destinationTemplate = body?.destinationTemplate
  const page = body?.page === undefined ? 1 : body.page
  const asOf = body?.asOf
  if (
    !filters
    || !isFilingDestinationTemplate(destinationTemplate)
    || typeof page !== 'number'
    || !Number.isSafeInteger(page)
    || page < 1
    || (asOf !== undefined && (
      typeof asOf !== 'number'
      || !Number.isSafeInteger(asOf)
      || Number.isNaN(new Date(asOf).getTime())
    ))
  ) {
    response.status(400).json({
      error: 'Provide valid filters, a destination template, and a positive page number'
    })
    return
  }

  store.initializeDatabase(project)
  const db = store.openDatabase(project)
  try {
    response.json(collectFilingPreview(
      db,
      filters,
      destinationTemplate.trim(),
      typeof asOf === 'number' ? asOf : Date.now(),
      page
    ))
  } finally {
    db.close()
  }
})

app.post('/api/:project/filing-rules', (request, response) => {
  const project = request.params.project
  if (!isValidProjectName(project)) {
    response.status(400).json({ error: 'Invalid account name' })
    return
  }
  if (!store.exists(project)) {
    response.status(404).json({ error: `Account "${project}" was not found` })
    return
  }

  const draft = parseFilingRuleDraft(request.body)
  if (!draft) {
    response.status(400).json({ error: 'Provide a name, valid filters, and a valid destination template' })
    return
  }

  store.initializeDatabase(project)
  const db = store.openDatabase(project)
  try {
    try {
      response.status(201).json(new FilingRuleRepository(db).create(draft))
    } catch (error) {
      if (!(error instanceof DuplicateFilingRuleNameError)) throw error
      response.status(409).json({ error: error.message })
    }
  } finally {
    db.close()
  }
})

app.put('/api/:project/filing-rules/:ruleId', (request, response) => {
  const project = request.params.project
  const ruleId = Number(request.params.ruleId)
  if (!isValidProjectName(project)) {
    response.status(400).json({ error: 'Invalid account name' })
    return
  }
  if (!store.exists(project)) {
    response.status(404).json({ error: `Account "${project}" was not found` })
    return
  }
  if (!Number.isSafeInteger(ruleId) || ruleId < 1) {
    response.status(400).json({ error: 'Invalid filing rule ID' })
    return
  }

  const draft = parseFilingRuleDraft(request.body)
  if (!draft) {
    response.status(400).json({ error: 'Provide a name, valid filters, and a valid destination template' })
    return
  }

  store.initializeDatabase(project)
  const db = store.openDatabase(project)
  try {
    try {
      const rule = new FilingRuleRepository(db).update(ruleId, draft)
      if (!rule) {
        response.status(404).json({ error: `Filing rule "${ruleId}" was not found` })
        return
      }
      response.json(rule)
    } catch (error) {
      if (!(error instanceof DuplicateFilingRuleNameError)) throw error
      response.status(409).json({ error: error.message })
    }
  } finally {
    db.close()
  }
})

app.delete('/api/:project/filing-rules/:ruleId', (request, response) => {
  const project = request.params.project
  const ruleId = Number(request.params.ruleId)
  if (!isValidProjectName(project)) {
    response.status(400).json({ error: 'Invalid account name' })
    return
  }
  if (!store.exists(project)) {
    response.status(404).json({ error: `Account "${project}" was not found` })
    return
  }
  if (!Number.isSafeInteger(ruleId) || ruleId < 1) {
    response.status(400).json({ error: 'Invalid filing rule ID' })
    return
  }

  store.initializeDatabase(project)
  const db = store.openDatabase(project)
  try {
    if (!new FilingRuleRepository(db).remove(ruleId)) {
      response.status(404).json({ error: `Filing rule "${ruleId}" was not found` })
      return
    }
    response.status(204).end()
  } finally {
    db.close()
  }
})

app.get('/api/:project/senders/:rootDomain/messages', (request, response) => {
  const project = request.params.project
  if (!isValidProjectName(project)) {
    response.status(400).json({ error: 'Invalid account name' })
    return
  }
  if (!store.exists(project)) {
    response.status(404).json({ error: `Account "${project}" was not found` })
    return
  }

  const requestedLimit = Number(request.query.limit ?? 50)
  if (!Number.isInteger(requestedLimit) || requestedLimit < 1) {
    response.status(400).json({ error: 'limit must be a positive integer' })
    return
  }
  const limit = Math.min(requestedLimit, 50)

  store.initializeDatabase(project)
  const db = store.openDatabase(project)
  try {
    const messages = new SenderRepository(db).listRecentMessages(request.params.rootDomain, limit)
    if (messages === null) {
      response.status(404).json({ error: `Sender group "${request.params.rootDomain}" was not found` })
      return
    }
    response.json(messages)
  } finally {
    db.close()
  }
})

app.post('/api/:project/message-preview', (request, response) => {
  const project = request.params.project
  if (!isValidProjectName(project)) {
    response.status(400).json({ error: 'Invalid account name' })
    return
  }
  if (!store.exists(project)) {
    response.status(404).json({ error: `Account "${project}" was not found` })
    return
  }

  const body = request.body as { folder?: unknown; uid?: unknown }
  if (
    typeof body?.folder !== 'string'
    || body.folder.length === 0
    || body.folder.length > 512
    || typeof body.uid !== 'number'
    || !Number.isSafeInteger(body.uid)
    || body.uid < 1
  ) {
    response.status(400).json({ error: 'folder and positive integer uid are required' })
    return
  }

  store.initializeDatabase(project)
  const db = store.openDatabase(project)
  try {
    const repository = new SenderRepository(db)
    const serialized = repository.getMessageDistillation(body.folder, body.uid)
    if (serialized === undefined) {
      response.status(404).json({ error: 'Message is not in the local index' })
      return
    }
    if (serialized === null) {
      response.json({ distillation: null, html: '' })
      return
    }
    const bodyDistiller = new EmailBodyDistiller()
    const distillation = bodyDistiller.deserialize(serialized)
    response.json({
      distillation,
      html: bodyDistiller.toHtml(distillation)
    })
  } catch (error) {
    response.status(500).json({
      error: error instanceof Error ? error.message : String(error)
    })
  } finally {
    db.close()
  }
})

app.post('/api/:project/disposition', (request, response) => {
  const project = request.params.project
  if (!isValidProjectName(project)) {
    response.status(400).json({ error: 'Invalid account name' })
    return
  }
  if (!store.exists(project)) {
    response.status(404).json({ error: `Account "${project}" was not found` })
    return
  }

  const body = request.body as {
    senderKey?: string
    disposition?: unknown
    trashRetentionWeeks?: unknown
  }

  const senderKey = body?.senderKey
  const disposition = body?.disposition
  const trashRetentionWeeks = body?.trashRetentionWeeks
  if (
    typeof senderKey !== 'string'
    || senderKey.length === 0
    || !isDisposition(disposition)
    || (
      trashRetentionWeeks !== undefined
      && (disposition !== 'TRASH' || !isTrashRetentionWeeks(trashRetentionWeeks))
    )
  ) {
    response.status(400).json({
      error: 'senderKey and disposition are required; Trash retention must be 0, 1, 2, 3, 4, or 6 weeks and only applies to TRASH'
    })
    return
  }

  store.initializeDatabase(project)
  const db = store.openDatabase(project)
  try {
    const repository = new SenderRepository(db)
    const updated = repository.setDisposition(
      senderKey,
      disposition,
      trashRetentionWeeks as TrashRetentionWeeks | undefined
    )
    if (!updated) {
      response.status(404).json({ error: `Sender group "${senderKey}" was not found` })
      return
    }
    const updatedSender = repository.list().find((sender) => sender.rootDomain === senderKey)
    response.json({
      senderKey,
      disposition,
      queued: disposition !== 'PENDING' && disposition !== 'KEEP',
      trashRetentionWeeks: updatedSender?.trashRetentionWeeks ?? 0
    })
  } finally {
    db.close()
  }
})

app.post('/api/:project/tags', (request, response) => {
  const project = request.params.project
  if (!isValidProjectName(project)) {
    response.status(400).json({ error: 'Invalid account name' })
    return
  }
  if (!store.exists(project)) {
    response.status(404).json({ error: `Account "${project}" was not found` })
    return
  }

  const body = request.body as {
    senderKey?: unknown
    identityLabels?: unknown
    sectorLabels?: unknown
    relationshipLabels?: unknown
    behaviorLabels?: unknown
    displayName?: unknown
  }
  const displayName = body?.displayName
  if (
    typeof body?.senderKey !== 'string'
    || body.senderKey.length === 0
    || !isSenderLabelSelection(body.identityLabels, isSenderIdentityLabel)
    || !isSenderLabelSelection(body.sectorLabels, isSenderSectorLabel)
    || !isSenderLabelSelection(body.relationshipLabels, isSenderRelationshipLabel)
    || !isSenderLabelSelection(body.behaviorLabels, isSenderBehaviorLabel)
    || !(displayName === undefined || isSenderDisplayName(displayName))
  ) {
    response.status(400).json({
      error: 'senderKey and all label selections are required; labels must be arrays or null, and displayName must be text or null when supplied'
    })
    return
  }

  store.initializeDatabase(project)
  const db = store.openDatabase(project)
  try {
    const repository = new SenderRepository(db)
    const updated = repository.setTags(
      body.senderKey,
      {
        identityLabels: body.identityLabels as SenderIdentityLabel[] | null,
        sectorLabels: body.sectorLabels as SenderSectorLabel[] | null,
        relationshipLabels: body.relationshipLabels as SenderRelationshipLabel[] | null,
        behaviorLabels: body.behaviorLabels as SenderBehaviorLabel[] | null
      },
      displayName
    )
    if (!updated) {
      response.status(404).json({ error: `Sender group "${body.senderKey}" was not found` })
      return
    }
    response.json(repository.list().find((sender) => sender.rootDomain === body.senderKey))
  } finally {
    db.close()
  }
})

app.listen(port, () => {
  console.log(`Mail-Stop API listening on http://localhost:${port}`)
})

function isValidProjectName(name: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(name)
}

function isDisposition(value: unknown): value is Disposition {
  return value === 'PENDING'
    || value === 'KEEP'
    || value === 'ARCHIVE'
    || value === 'TRASH'
    || value === 'UNSUBSCRIBE'
    || value === 'BLOCK'
}

function isSenderLabelSelection<T extends string>(
  value: unknown,
  isLabel: (label: unknown) => label is T
): value is T[] | null {
  return value === null || (Array.isArray(value) && value.every(isLabel))
}

function isSenderIdentityLabel(value: unknown): value is SenderIdentityLabel {
  return value === 'PERSON' || value === 'ORGANIZATION'
}

function isSenderSectorLabel(value: unknown): value is SenderSectorLabel {
  return value === 'GOVERNMENT'
    || value === 'HEALTHCARE'
    || value === 'LEGAL'
    || value === 'EDUCATION'
    || value === 'FINANCIAL'
    || value === 'SALES_MARKETING'
    || value === 'TRAVEL'
    || value === 'INSURANCE'
    || value === 'DINING'
    || value === 'EMPLOYMENT'
}

function isSenderRelationshipLabel(value: unknown): value is SenderRelationshipLabel {
  return value === 'KNOWN_CONTACT' || value === 'PERSONAL_CORRESPONDENCE'
}

function isSenderBehaviorLabel(value: unknown): value is SenderBehaviorLabel {
  return value === 'BULK'
    || value === 'NEWSLETTER'
    || value === 'TRANSACTIONAL'
    || value === 'REVIEW'
    || value === 'SPAM_SUSPICIOUS'
}

function isSenderDisplayName(value: unknown): value is string | null {
  return value === null
    || (typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 120)
}
