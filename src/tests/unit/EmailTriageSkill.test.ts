import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadEmailTriageSkill } from '../../services/EmailTriageSkill'

const temporaryDirectories: string[] = []

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function createSkillDirectory(requestVersion = '1.0'): string {
  const directory = mkdtempSync(join(tmpdir(), 'mail-stop-skill-'))
  temporaryDirectories.push(directory)
  mkdirSync(join(directory, 'references'))
  mkdirSync(join(directory, 'schemas'))
  writeFileSync(join(directory, 'SKILL.md'), '# Email triage', 'utf8')
  const references = [
    '01-classification-taxonomy.md',
    '02-input-specification.md',
    '03-output-specification.md',
    '04-rules-and-security-model.md',
    '05-execution-and-integration.md'
  ]
  for (const filename of references) {
    writeFileSync(
      join(directory, 'references', filename),
      filename.startsWith('01-')
        ? '| `intent.transactional` | Transactional message |\n'
        : filename,
      'utf8'
    )
  }
  writeFileSync(
    join(directory, 'schemas', 'request.schema.json'),
    JSON.stringify({
      type: 'object',
      properties: { schema_version: { const: requestVersion } }
    }),
    'utf8'
  )
  writeFileSync(
    join(directory, 'schemas', 'result.schema.json'),
    JSON.stringify({
      type: 'object',
      properties: { schema_version: { const: '1.0' } }
    }),
    'utf8'
  )
  return directory
}

describe('loadEmailTriageSkill', () => {
  it('loads instructions, contract schemas, and built-in tags from the skill directory', () => {
    const directory = createSkillDirectory()

    const skill = loadEmailTriageSkill(directory)

    expect(skill.directory).toBe(directory)
    expect(skill.instructions).toContain('--- references/05-execution-and-integration.md ---')
    expect(skill.instructions).toContain('--- schemas/result.schema.json ---')
    expect(skill.enabledTags).toEqual(['intent.transactional'])
  })

  it('rejects schemas with an unsupported contract version', () => {
    const directory = createSkillDirectory('2.0')

    expect(() => loadEmailTriageSkill(directory)).toThrow('must support version 1.0')
  })
})
