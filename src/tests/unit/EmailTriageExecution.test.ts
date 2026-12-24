import type { AnySchema } from 'ajv'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  executeEmailTriage,
  validateEmailTriageResult,
  type EmailTriageProvider,
  type EmailTriageResult
} from '../../services/EmailTriageExecution'
import type { EmailTriageRequest } from '../../services/SkillRequestBuilder'
import type { EmailTriageSkill } from '../../services/EmailTriageSkill'
import { writeEmailTriageResult } from '../../services/EmailTriageResultWriter'

const requestSchema: AnySchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  required: ['schema_version', 'request_id', 'messages', 'policy'],
  properties: {
    schema_version: { const: '1.0' },
    request_id: { type: 'string' },
    messages: { type: 'array', minItems: 1 },
    policy: { type: 'object' }
  }
}

const resultSchema: AnySchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  additionalProperties: false,
  required: ['schema_version', 'request_id', 'status', 'results', 'errors'],
  properties: {
    schema_version: { const: '1.0' },
    request_id: { type: 'string' },
    status: { enum: ['ok', 'partial', 'error'] },
    results: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['message_id', 'tags', 'summary', 'actions', 'requires_review', 'warnings'],
        properties: {
          message_id: { type: 'string' },
          tags: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['key', 'value', 'evidence'],
              properties: {
                key: { type: 'string' },
                value: { enum: [true, false, 'unknown'] },
                evidence: { type: 'array', items: { type: 'string' } }
              }
            }
          },
          summary: { type: ['string', 'null'] },
          actions: {
            type: 'array',
            items: {
              type: 'object',
              required: ['type', 'requires_approval'],
              properties: {
                type: { type: 'string' },
                requires_approval: { type: 'boolean' },
                tag: { type: 'string' },
                destination: { type: 'string' }
              }
            }
          },
          requires_review: { type: 'boolean' },
          warnings: { type: 'array', items: { type: 'string' } }
        }
      }
    },
    errors: {
      type: 'array',
      items: {
        type: 'object',
        required: ['code', 'message'],
        properties: { code: { type: 'string' }, message: { type: 'string' } }
      }
    }
  }
}

const request: EmailTriageRequest = {
  schema_version: '1.0',
  request_id: 'request-1',
  messages: [{
    id: 'mail-stop/lydia/INBOX/12',
    sender: { address: 'sender@example.test', display_name: 'Sender' },
    subject: 'Order confirmation',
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
    enabled_tags: ['intent.transactional'],
    allowed_action_types: ['TAG', 'NO_ACTION', 'REQUEST_REVIEW'],
    allowed_custom_tags: [],
    allowed_destinations: [],
    require_review_for: ['DELETE_PERMANENTLY', 'TRASH', 'CREATE_FOLDER', 'FORWARD', 'SEND'],
    default_action: 'NO_ACTION'
  }
}

const skill: EmailTriageSkill = {
  directory: 'skill',
  instructions: 'Follow the email triage contract.',
  requestSchema,
  resultSchema,
  enabledTags: ['intent.transactional']
}

function createResult(overrides: Partial<EmailTriageResult> = {}): EmailTriageResult {
  return {
    schema_version: '1.0',
    request_id: request.request_id,
    status: 'ok',
    results: [{
      message_id: request.messages[0].id,
      tags: [{
        key: 'intent.transactional',
        value: true,
        evidence: ['subject']
      }],
      summary: 'An order confirmation.',
      actions: [],
      requires_review: false,
      warnings: []
    }],
    errors: [],
    ...overrides
  }
}

describe('executeEmailTriage', () => {
  it('validates request and result schemas and correlates the result to the request', async () => {
    const result = createResult()
    const provider: EmailTriageProvider = {
      name: 'test',
      analyze: vi.fn(async () => result)
    }

    await expect(executeEmailTriage(provider, skill, request)).resolves.toEqual(result)
    expect(provider.analyze).toHaveBeenCalledWith(request, skill, undefined)
  })

  it('rejects mismatched IDs, reordered output, and disallowed proposals', () => {
    expect(() => validateEmailTriageResult(
      createResult({ request_id: 'other-request' }),
      request,
      resultSchema
    )).toThrow('request_id does not match')

    expect(() => validateEmailTriageResult(
      createResult({
        results: [{ ...createResult().results[0], message_id: 'another-message' }]
      }),
      request,
      resultSchema
    )).toThrow('message IDs or order')

    expect(() => validateEmailTriageResult(
      createResult({
        results: [{
          ...createResult().results[0],
          actions: [{ type: 'MOVE', destination: 'Archive', requires_approval: false }]
        }]
      }),
      request,
      resultSchema
    )).toThrow('disallowed action')
  })
})

describe('writeEmailTriageResult', () => {
  it('writes JSON to the requested directory without overwriting an existing result', () => {
    const root = mkdtempSync(join(tmpdir(), 'mail-stop-triage-result-'))
    try {
      const outputPath = writeEmailTriageResult(join(root, 'tmp'), createResult())
      expect(JSON.parse(readFileSync(outputPath, 'utf8'))).toEqual(createResult())
      expect(() => writeEmailTriageResult(join(root, 'tmp'), createResult()))
        .toThrow(/already exists|file already exists/i)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
