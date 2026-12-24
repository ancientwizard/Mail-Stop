import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { AnySchema } from 'ajv'

const referenceFiles = [
  '01-classification-taxonomy.md',
  '02-input-specification.md',
  '03-output-specification.md',
  '04-rules-and-security-model.md',
  '05-execution-and-integration.md'
]

export interface EmailTriageSkill {
  directory: string
  instructions: string
  requestSchema: AnySchema
  resultSchema: AnySchema
  enabledTags: string[]
}

export function loadEmailTriageSkill(directory: string): EmailTriageSkill {
  const skillMarkdown = readSkillFile(directory, 'SKILL.md')
  const references = referenceFiles.map((filename) => ({
    filename,
    content: readSkillFile(directory, join('references', filename))
  }))
  const requestSchemaSource = readSkillFile(directory, join('schemas', 'request.schema.json'))
  const resultSchemaSource = readSkillFile(directory, join('schemas', 'result.schema.json'))
  const requestSchema = parseJsonSchema(requestSchemaSource, 'schemas/request.schema.json')
  const resultSchema = parseJsonSchema(resultSchemaSource, 'schemas/result.schema.json')
  assertSchemaVersion(requestSchema, 'schemas/request.schema.json')
  assertSchemaVersion(resultSchema, 'schemas/result.schema.json')
  const taxonomy = references[0].content
  const enabledTags = Array.from(taxonomy.matchAll(
    /^\|\s*`([a-z][a-z0-9]*(?:\.[a-z][a-z0-9_]*)+)`\s*\|/gm
  ), (match) => match[1])
  if (enabledTags.length === 0 || new Set(enabledTags).size !== enabledTags.length) {
    throw new Error('The email-triage taxonomy has no valid unique tag keys')
  }

  return {
    directory,
    instructions: [
      `--- SKILL.md ---\n${skillMarkdown}`,
      ...references.map(({ filename, content }) =>
        `--- references/${filename} ---\n${content}`),
      `--- schemas/request.schema.json ---\n${requestSchemaSource}`,
      `--- schemas/result.schema.json ---\n${resultSchemaSource}`
    ].join('\n\n'),
    requestSchema,
    resultSchema,
    enabledTags
  }
}

function readSkillFile(directory: string, relativePath: string): string {
  const path = resolve(directory, relativePath)
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`Could not read email-triage skill file "${relativePath}": ${reason}`)
  }
}

function parseJsonSchema(source: string, path: string): AnySchema {
  let schema: unknown
  try {
    schema = JSON.parse(source)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`Could not parse email-triage schema "${path}": ${reason}`)
  }
  if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) {
    throw new Error(`Email-triage schema "${path}" must be a JSON object`)
  }
  return schema as AnySchema
}

function assertSchemaVersion(schema: AnySchema, path: string): void {
  const value: unknown = schema
  if (
    typeof value !== 'object'
    || value === null
    || !('properties' in value)
    || typeof value.properties !== 'object'
    || value.properties === null
    || !('schema_version' in value.properties)
    || typeof value.properties.schema_version !== 'object'
    || value.properties.schema_version === null
    || !('const' in value.properties.schema_version)
    || value.properties.schema_version.const !== '1.0'
  ) {
    throw new Error(`Email-triage schema "${path}" must support version 1.0`)
  }
}
