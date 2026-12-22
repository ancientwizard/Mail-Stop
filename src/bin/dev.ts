#!/usr/bin/env node

import { execFile } from 'node:child_process'
import concurrently, { type CloseEvent } from 'concurrently'

const webUrl = 'http://localhost:5173/'

let activeServices: ReturnType<typeof concurrently> | null = null
let pendingAction: Promise<void> | null = null
let isStopping = false

async function main(): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('The development menu requires an interactive terminal.')
  }

  process.stdin.setEncoding('utf8')
  process.stdin.setRawMode(true)
  process.stdin.resume()
  process.stdin.on('data', handleInput)
  process.on('SIGINT', handleInterrupt)
  process.on('SIGTERM', handleInterrupt)

  startServices()
  printMenu()
}

function startServices(): void {
  const services = concurrently([
    { command: 'npm:dev:server', name: 'API', prefixColor: 'cyan' },
    { command: 'npm:dev:web', name: 'WEB', prefixColor: 'magenta' }
  ], {
    prefix: 'name',
    killOthersOn: ['failure', 'success'],
    successCondition: 'all'
  })

  activeServices = services
  void services.result.then(
    (events) => handleUnexpectedExit(services, events),
    (error: unknown) => handleUnexpectedExit(services, error)
  )
}

function handleUnexpectedExit(
  services: ReturnType<typeof concurrently>,
  reason: unknown
): void {
  if (activeServices !== services || isStopping) return

  activeServices = null
  console.error(`Development servers stopped unexpectedly: ${formatExitReason(reason)}`)
  void quit(1)
}

function formatExitReason(reason: unknown): string {
  if (Array.isArray(reason)) {
    return reason.map((event) => {
      if (isCloseEvent(event)) return `${event.command.name} exited (${event.exitCode})`
      return String(event)
    }).join(', ')
  }
  return reason instanceof Error ? reason.message : String(reason)
}

function isCloseEvent(value: unknown): value is CloseEvent {
  return typeof value === 'object'
    && value !== null
    && 'command' in value
    && 'exitCode' in value
}

function handleInput(input: string): void {
  for (const key of input.toLowerCase()) {
    if (key === 'q' || key === '\u0003') {
      void quit()
      return
    }
    if (key === 'r') {
      restartServices()
      return
    }
    if (key === 'o') {
      openUi()
      return
    }
    if (key === 'h') {
      printHelp()
      return
    }
  }
}

function restartServices(): void {
  if (pendingAction || isStopping) return

  pendingAction = stopAndRestartServices()
  void pendingAction.then(
    () => {
      pendingAction = null
      if (!isStopping) printMenu()
    },
    (error: unknown) => {
      pendingAction = null
      console.error(`Could not restart development servers: ${formatExitReason(error)}`)
      void quit(1)
    }
  )
}

async function stopAndRestartServices(): Promise<void> {
  const services = activeServices
  if (!services) {
    startServices()
    return
  }

  activeServices = null
  console.log('Restarting development servers...')
  for (const command of services.commands) command.kill()

  let events: CloseEvent[]
  try {
    events = await services.result
  } catch (error: unknown) {
    if (!Array.isArray(error) || !error.every(isCloseEvent)) throw error
    events = error
  }

  const unexpectedExits = events.filter((event) => !event.killed && event.exitCode !== 0)
  if (unexpectedExits.length > 0) {
    throw new Error(formatExitReason(unexpectedExits))
  }

  if (!isStopping) startServices()
}

function openUi(): void {
  const command = process.platform === 'win32'
    ? 'rundll32.exe'
    : process.platform === 'darwin'
      ? 'open'
      : 'xdg-open'
  const args = process.platform === 'win32'
    ? ['url.dll,FileProtocolHandler', webUrl]
    : [webUrl]

  execFile(command, args, (error) => {
    if (error) {
      console.error(`Could not open the UI in your browser: ${error.message}`)
      return
    }
    console.log(`Opened ${webUrl} in your default browser.`)
  })
}

function printMenu(): void {
  console.log('Dev menu: [h]elp  [o]pen UI  [r]estart servers  [q]uit')
}

function printHelp(): void {
  console.log([
    '',
    'Mail-Stop development controls:',
    '  h  Show this help',
    '  o  Open the UI in your default browser',
    '  r  Restart the API and web development servers',
    '  q  Stop both servers and quit',
    ''
  ].join('\n'))
  printMenu()
}

function handleInterrupt(): void {
  void quit()
}

async function quit(exitCode = 0): Promise<void> {
  if (isStopping) return
  isStopping = true
  process.stdin.off('data', handleInput)
  process.stdin.setRawMode(false)
  process.stdin.pause()
  process.off('SIGINT', handleInterrupt)
  process.off('SIGTERM', handleInterrupt)

  if (pendingAction) {
    try {
      await pendingAction
    } catch {
      exitCode = 1
    }
  }

  const services = activeServices
  activeServices = null
  if (services) {
    for (const command of services.commands) command.kill()
    try {
      const events = await services.result
      const unexpectedExits = events.filter((event) => !event.killed && event.exitCode !== 0)
      if (unexpectedExits.length > 0) {
        console.error(`Development servers exited unexpectedly: ${formatExitReason(unexpectedExits)}`)
        exitCode = 1
      }
    } catch (error: unknown) {
      if (Array.isArray(error) && error.every(isCloseEvent)) {
        const unexpectedExits = error.filter((event) => !event.killed && event.exitCode !== 0)
        if (unexpectedExits.length > 0) {
          console.error(`Development servers exited unexpectedly: ${formatExitReason(unexpectedExits)}`)
          exitCode = 1
        }
      } else {
        console.error(`Could not stop development servers: ${formatExitReason(error)}`)
        exitCode = 1
      }
    }
  }

  console.log('Development servers stopped.')
  process.exitCode = exitCode
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
