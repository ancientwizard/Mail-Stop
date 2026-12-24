import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const session = {
    sessionId: 'copilot-session',
    sendAndWait: vi.fn(async () => ({ data: { content: '{"request_id":"r1"}' } })),
    disconnect: vi.fn(async () => undefined)
  }
  const client = {
    start: vi.fn(async () => undefined),
    createSession: vi.fn(async () => session),
    deleteSession: vi.fn(async () => undefined),
    stop: vi.fn(async () => [])
  }
  const CopilotClient = vi.fn(function () {
    return client
  })
  const RuntimeConnection = {
    forSpawnedStdio: vi.fn((options: unknown) => options)
  }
  return { session, client, CopilotClient, RuntimeConnection }
})

vi.mock('@microsoft/copilot-sdk', () => ({
  CopilotClient: mocks.CopilotClient,
  RuntimeConnection: mocks.RuntimeConnection
}))

import { CopilotTriageProvider } from '../../services/CopilotTriageProvider'
import type { EmailTriageRequest } from '../../services/SkillRequestBuilder'
import type { EmailTriageSkill } from '../../services/EmailTriageSkill'

const request: EmailTriageRequest = {
  schema_version: '1.0',
  request_id: 'r1',
  messages: [{
    id: 'mail-stop/account/INBOX/12',
    sender: { address: 'sender@example.test', display_name: null },
    subject: 'Test',
    received_at: null,
    body: null,
    metadata: {
      has_links: null,
      has_images: null,
      has_unsubscribe: false,
      headers: {
        'List-ID': null,
        'List-Unsubscribe': null,
        Precedence: null
      }
    }
  }],
  policy: {
    enabled_tags: [],
    allowed_action_types: ['TAG', 'NO_ACTION', 'REQUEST_REVIEW'],
    allowed_custom_tags: [],
    allowed_destinations: [],
    require_review_for: ['DELETE_PERMANENTLY', 'TRASH', 'CREATE_FOLDER', 'FORWARD', 'SEND'],
    default_action: 'NO_ACTION'
  }
}

const skill: EmailTriageSkill = {
  directory: 'skill',
  instructions: 'Instructions',
  requestSchema: { type: 'object' },
  resultSchema: { type: 'object' },
  enabledTags: []
}

describe('CopilotTriageProvider', () => {
  beforeEach(() => {
    mocks.CopilotClient.mockClear()
    mocks.RuntimeConnection.forSpawnedStdio.mockClear()
    mocks.client.start.mockClear()
    mocks.client.createSession.mockClear()
    mocks.client.deleteSession.mockClear()
    mocks.client.stop.mockClear()
    mocks.session.sendAndWait.mockReset()
    mocks.session.sendAndWait.mockResolvedValue({ data: { content: '{"request_id":"r1"}' } })
    mocks.session.disconnect.mockClear()
  })

  it('uses a separate tool-free Copilot session and deletes it after the run', async () => {
    const provider = new CopilotTriageProvider()

    await expect(provider.analyze(request, skill, 'model-id'))
      .resolves.toEqual({ request_id: 'r1' })

    expect(mocks.CopilotClient).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'coding-agent',
      github: { useLoggedInUser: true }
    }))
    expect(mocks.client.createSession).toHaveBeenCalledWith(expect.objectContaining({
      model: 'model-id',
      tools: { availableTools: [] },
      systemMessage: expect.objectContaining({
        content: expect.stringContaining('Instructions')
      })
    }))
    expect(mocks.session.sendAndWait).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: expect.stringContaining(JSON.stringify(request)) }),
      expect.any(Number)
    )
    expect(mocks.session.disconnect).toHaveBeenCalledOnce()
    expect(mocks.client.deleteSession).toHaveBeenCalledWith('copilot-session')
    expect(mocks.client.stop).toHaveBeenCalledOnce()
  })

  it('cleans up and rejects malformed model output', async () => {
    mocks.session.sendAndWait.mockResolvedValueOnce({ data: { content: 'not JSON' } })

    await expect(new CopilotTriageProvider().analyze(request, skill))
      .rejects.toThrow('malformed JSON')
    expect(mocks.client.deleteSession).toHaveBeenCalledWith('copilot-session')
    expect(mocks.client.stop).toHaveBeenCalledOnce()
  })
})
