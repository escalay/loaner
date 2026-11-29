import { z } from 'zod'
import type { MachineTool } from './tools.ts'

/** The registration half of `document.modelContext` (WebMCP), as the spec's IDL has it. */
interface ModelContextRegistry {
  registerTool(
    tool: {
      name: string
      title?: string
      description: string
      inputSchema?: object
      annotations?: { readOnlyHint?: boolean }
      execute(input: object, options: { signal: AbortSignal }): Promise<unknown>
    },
    options?: { signal?: AbortSignal },
  ): Promise<void>
  waitForToolsUntil?(promise: Promise<unknown>): void
}

const registryOf = (doc: Document) => (doc as Document & { modelContext?: ModelContextRegistry }).modelContext

/**
 * Publishes the tools on the page through WebMCP, so any agent visiting it (a browser's
 * own, an extension) can use the machine. Returns a function that withdraws them.
 * Browsers without WebMCP get nothing and no error.
 */
export const publishWebMcp = (tools: MachineTool[], doc: Document = document): (() => void) => {
  const registry = registryOf(doc)
  if (!registry?.registerTool) return () => {}
  const withdraw = new AbortController()
  const registered = Promise.all(
    tools.map((t) =>
      registry.registerTool(
        {
          name: t.name,
          title: t.label,
          description: t.description,
          inputSchema: z.toJSONSchema(t.input, { io: 'input' }),
          annotations: { readOnlyHint: t.readOnly ?? false },
          execute: (input) => t.execute(t.input.parse(input ?? {})),
        },
        { signal: withdraw.signal },
      ),
    ),
  ).catch((error) => console.warn('WebMCP registration failed', error))
  registry.waitForToolsUntil?.(registered)
  return () => withdraw.abort()
}
