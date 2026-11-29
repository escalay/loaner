import type { MachineEvent } from './machine.js'

type Listener = (event: MachineEvent) => void

/** A tiny emitter for machine events; a failing listener never breaks the machine. */
export const createEvents = () => {
  const listeners = new Set<Listener>()

  const emit = (event: MachineEvent) => {
    for (const listener of listeners) {
      try {
        listener(event)
      } catch (error) {
        console.error('machine event listener failed', error)
      }
    }
  }

  const on = (listener: Listener) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  return { emit, on }
}

let runCount = 0
export const newRunId = () => `run_${Date.now().toString(36)}_${++runCount}`
