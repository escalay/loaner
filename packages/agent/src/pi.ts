import { z } from 'zod'
import type { MachineTool } from './tools.js'

/** The pi-agent tool shape agentak's createPiSession({ tools }) takes. */
export interface PiTool {
  name: string
  label: string
  description: string
  parameters: Record<string, unknown>
  executionMode: 'sequential'
  execute(
    id: string,
    params: unknown,
  ): Promise<{ content: { type: 'text'; text: string }[]; details: undefined }>
}

/** Hands machine tools to agentak's Pi agent loop; a thrown error shows as a failed call. */
export const toPiTools = (tools: MachineTool[]): PiTool[] =>
  tools.map((t) => ({
    name: t.name,
    label: t.label,
    description: t.description,
    parameters: z.toJSONSchema(t.input, { io: 'input' }) as Record<string, unknown>,
    executionMode: 'sequential',
    execute: async (_id, params) => {
      const text = await t.execute(t.input.parse(params ?? {}))
      return { content: [{ type: 'text', text }], details: undefined }
    },
  }))
