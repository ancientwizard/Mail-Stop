import 'dotenv/config'
import express from 'express'
import { AccountStore } from '../services/AccountStore'
import { SenderRepository } from '../services/SenderRepository'
import type { Disposition } from '../domain/types'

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

  const requestedLimit = Number(request.query.limit ?? 8)
  if (!Number.isInteger(requestedLimit) || requestedLimit < 1) {
    response.status(400).json({ error: 'limit must be a positive integer' })
    return
  }
  const limit = Math.min(requestedLimit, 10)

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
  }

  const senderKey = body?.senderKey
  const disposition = body?.disposition
  if (typeof senderKey !== 'string' || senderKey.length === 0 || !isDisposition(disposition)) {
    response.status(400).json({ error: 'senderKey and disposition are required' })
    return
  }

  store.initializeDatabase(project)
  const db = store.openDatabase(project)
  try {
    const updated = new SenderRepository(db).setDisposition(senderKey, disposition)
    if (!updated) {
      response.status(404).json({ error: `Sender group "${senderKey}" was not found` })
      return
    }
    response.json({ senderKey, disposition, queued: disposition !== 'PENDING' })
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
