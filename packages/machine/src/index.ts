export type { Exec, Machine, MachineEvent, RunOptions, RunResult, WriteResult } from './machine.ts'
export { desktopMachine, type DesktopHost, type DesktopOptions } from './desktop.ts'
export { sdkMachine, type SdkMachineOptions } from './sdk.ts'
export { SETUP_LINE, findExit, lastMarker } from './prompt-marker.ts'
