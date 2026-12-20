import 'dotenv/config'
import express from 'express'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

const app = express()
app.use(express.json())

const port = Number(process.env.MAIL_STOP_PORT ?? 3001)

app.get('/api/projects', (_request, response) => {
  try {
    const projectsPath = join(process.cwd(), 'projects')
    const projects = readdirSync(projectsPath, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
    response.json(projects)
  } catch {
    response.json([])
  }
})

app.get('/api/:project/senders', (request, response) => {
  response.json([
    {
      rootDomain: 'store.com',
      exactAddresses: ['deals@promo.store.com', 'receipts@orders.store.com'],
      totalMessages: 184,
      unreadMessages: 176,
      unreadRatio: 0.956,
      category: 'Organization / Bulk',
      disposition: 'PENDING'
    }
  ].filter(() => request.params.project.length > 0))
})

app.post('/api/:project/disposition', (request, response) => {
  const { senderKey, disposition } = request.body as {
    senderKey?: string
    disposition?: string
  }

  if (!senderKey || !disposition) {
    response.status(400).json({ error: 'senderKey and disposition are required' })
    return
  }

  response.status(202).json({ senderKey, disposition, queued: true })
})

app.listen(port, () => {
  console.log(`Mail-Stop API listening on http://localhost:${port}`)
})
