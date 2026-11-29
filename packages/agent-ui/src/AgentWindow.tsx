import { machineTools, systemPrompt, toPiTools } from '@unkernel-agent/agent'
import type { Machine } from '@unkernel-agent/machine'
import { browserStorage, createPiSession, streamFor } from 'agentak/pi'
import { ChatPanel } from 'agentak/react'
import { useEffect, useMemo } from 'react'
import { ActivityBar } from './ActivityBar.js'

export interface AgentWindowProps {
  machine: Machine
  /** A key for OpenRouter; without one the chat's picker asks for a provider. */
  openRouterKey?: string
  /** "light" or "dark", to match the page around it. */
  colorScheme?: 'light' | 'dark'
}

const DEMO_PROMPTS = [
  {
    label: 'Count a repo’s lines by language',
    prompt:
      'Install git and python3, clone https://github.com/expressjs/express with --depth 1, ' +
      'then write and run a Python script that counts its lines of code by file extension. Show the top 5.',
  },
  { label: 'What is this machine?', prompt: 'Find out what this machine is: OS, CPU, memory, disk and network. Keep it short.' },
  { label: 'Start a web server', prompt: 'Write a tiny Python web server that serves a page saying hello, start it on port 8000 in the background, and check it with wget.' },
]

const MAX_OUTPUT_TOKENS = 16_384

/**
 * agentak's own stream, with each answer's length capped. Without the cap a request asks
 * for the model's whole window as output, and a capped OpenRouter key refuses it (402).
 */
const cappedStream: typeof streamFor = (model, context, options) =>
  streamFor(model, context, { ...options, maxTokens: Math.min(options?.maxTokens ?? MAX_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS) })

/** The chat window: any Machine in, a chat that uses it out. */
export const AgentWindow = ({ machine, openRouterKey, colorScheme = 'dark' }: AgentWindowProps) => {
  const session = useMemo(
    () =>
      createPiSession({
        systemPrompt,
        tools: toPiTools(machineTools(machine)) as never,
        storage: browserStorage(),
        history: true,
        streamFn: cappedStream,
        ...(openRouterKey ? { provider: 'openrouter', apiKey: openRouterKey } : {}),
      }),
    [machine, openRouterKey],
  )

  useEffect(() => () => session.dispose(), [session])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <ActivityBar machine={machine} colorScheme={colorScheme} />
      <ChatPanel
        session={session}
        prompts={DEMO_PROMPTS}
        greeting="I have my own Linux machine. Ask me to build, run or explore something, and watch the agent tab."
        placeholder="Ask the agent to do something on this machine…"
        className={colorScheme === 'dark' ? 'dark' : undefined}
        style={{ flex: '1 1 auto', minHeight: 0 }}
      />
    </div>
  )
}
