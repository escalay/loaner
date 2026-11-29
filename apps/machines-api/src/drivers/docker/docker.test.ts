import Docker from 'dockerode'
import { describeDriver } from '../contract.js'
import { dockerDriver } from './driver.js'

// The engine DOCKER_HOST names, or this box's: without one the suite is skipped, not failed
const engine = await new Docker()
  .ping()
  .then(() => true)
  .catch(() => false)

describeDriver('docker', () => dockerDriver({ namespace: 'machines-api-test' }), {
  skip: engine ? undefined : 'no Docker engine here',
})
