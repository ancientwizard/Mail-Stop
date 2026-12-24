import Ajv2020 from 'ajv/dist/2020'
import type { AnySchema } from 'ajv'
import addFormats from 'ajv-formats'
import type { EmailTriageRequest } from './SkillRequestBuilder'
import type { EmailTriageSkill } from './EmailTriageSkill'

export interface EmailTriageResult {
  schema_version: '1.0'
  request_id: string
  status: 'ok' | 'partial' | 'error'
  results: Array<{
    message_id: string
    tags: Array<{
      key: string
      value: boolean | 'unknown'
      evidence: string[]
    }>
    summary: string | null
    actions: Array<{
      type: string
      requires_approval: boolean
      destination?: string
      tag?: string
      flag?: string
      summary?: string
      entry?: Record<string, unknown>
      reason?: string
      rule_id?: string
    }>
    requires_review: boolean
    warnings: string[]
  }>
  errors: Array<{ code: string; message: string }>
}

export interface EmailTriageProvider {
  readonly name: string
  analyze(
    request: EmailTriageRequest,
    skill: EmailTriageSkill,
    model?: string
  ): Promise<unknown>
}

export async function executeEmailTriage(
  provider: EmailTriageProvider,
  skill: EmailTriageSkill,
  request: EmailTriageRequest,
  model?: string
): Promise<EmailTriageResult> {
  assertEmailTriageRequest(request, skill.requestSchema)
  const response = await provider.analyze(request, skill, model)
  return validateEmailTriageResult(response, request, skill.resultSchema)
}

export function assertEmailTriageRequest(
  request: EmailTriageRequest,
  schema: AnySchema
): void {
  assertSchema(request, schema, 'Email-triage request')
}

export function validateEmailTriageResult(
  value: unknown,
  request: EmailTriageRequest,
  schema: AnySchema
): EmailTriageResult {
  assertSchema(value, schema, 'Copilot result')
  const result = value as EmailTriageResult
  if (result.request_id !== request.request_id) {
    throw new Error('Copilot result request_id does not match the submitted request')
  }

  if (result.results.length === 0 && result.status === 'error') return result
  if (result.results.length !== request.messages.length) {
    throw new Error('Copilot result must include one result per submitted message')
  }
  for (const [index, messageResult] of result.results.entries()) {
    if (messageResult.message_id !== request.messages[index].id) {
      throw new Error('Copilot result message IDs or order do not match the submitted request')
    }
    if (
      messageResult.requires_review
      !== messageResult.actions.some((action) => action.requires_approval)
    ) {
      throw new Error(`Copilot result for message "${messageResult.message_id}" has inconsistent review status`)
    }
  }

  validateProposals(result, request)
  return result
}

function validateProposals(result: EmailTriageResult, request: EmailTriageRequest): void {
  const allowedTags = new Set<string>([
    ...request.policy.enabled_tags,
    ...request.policy.allowed_custom_tags
  ])
  const allowedActions = new Set<string>(request.policy.allowed_action_types)
  const reviewRequiredActions = new Set<string>(request.policy.require_review_for)

  for (const item of result.results) {
    for (const tag of item.tags) {
      if (!allowedTags.has(tag.key)) {
        throw new Error(`Copilot proposed unsupported tag "${tag.key}"`)
      }
    }
    for (const action of item.actions) {
      const safeFallback = action.type === 'NO_ACTION' || action.type === 'REQUEST_REVIEW'
      if (!safeFallback && !allowedActions.has(action.type)) {
        throw new Error(`Copilot proposed disallowed action "${action.type}"`)
      }
      if (action.type === 'TAG' && (!action.tag || !allowedTags.has(action.tag))) {
        throw new Error(`Copilot proposed unsupported tag action "${action.tag ?? ''}"`)
      }
      if (
        action.type === 'MOVE'
        && (!action.destination || !request.policy.allowed_destinations.includes(action.destination))
      ) {
        throw new Error(`Copilot proposed a disallowed destination "${action.destination ?? ''}"`)
      }
      if (reviewRequiredActions.has(action.type) && !action.requires_approval) {
        throw new Error(`Copilot action "${action.type}" must require approval`)
      }
    }
  }
}

function assertSchema(value: unknown, schema: AnySchema, label: string): void {
  const ajv = new Ajv2020({ allErrors: true, strict: false })
  addFormats(ajv)
  const validate = ajv.compile(schema)
  if (!validate(value)) {
    throw new Error(`${label} does not match the email-triage schema: ${ajv.errorsText(validate.errors)}`)
  }
}
