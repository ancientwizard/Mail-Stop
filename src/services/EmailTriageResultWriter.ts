import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import type { EmailTriageResult } from './EmailTriageExecution'

export function writeEmailTriageResult(
  outputDirectory: string,
  result: EmailTriageResult
): string {
  if (!outputDirectory.trim()) throw new Error('Output directory must not be empty')
  if (!/^[a-zA-Z0-9-]+$/.test(result.request_id)) {
    throw new Error('Result request_id cannot be used as a safe output filename')
  }

  const directory = resolve(outputDirectory)
  mkdirSync(directory, { recursive: true })
  const outputPath = resolve(directory, `email-triage-${result.request_id}.json`)
  if (basename(outputPath) !== `email-triage-${result.request_id}.json`) {
    throw new Error('Output path escaped the selected directory')
  }
  writeFileSync(outputPath, `${JSON.stringify(result, null, 2)}\n`, {
    encoding: 'utf8',
    flag: 'wx',
    mode: 0o600
  })
  return outputPath
}
