import { createHash, randomUUID } from 'node:crypto'
import { fault } from './files.mjs'
import { googleRequest } from './google-cloud.mjs'

// A UUIDv5 per stop lets Compute Engine deduplicate starts even across Cloud Run replicas.
function startRequestId(url, vm) {
  const namespace = Buffer.from('6ba7b8119dad11d180b400c04fd430c8', 'hex')
  const name = [url, vm.id, vm.lastStopTimestamp || vm.lastStartTimestamp || vm.creationTimestamp].join('/')
  const bytes = createHash('sha1').update(namespace).update(name).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 15) | 80
  bytes[8] = (bytes[8] & 63) | 128
  const hex = bytes.toString('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

export function studioMachine({ project, zone, vmName }, request = googleRequest) {
  const url = 'https://compute.googleapis.com/compute/v1/projects/' + project + '/zones/' + zone + '/instances/' + vmName
  let pending
  async function start() {
    const signal = AbortSignal.timeout(12000)
    const state = await request(url + '?fields=id,status,lastStopTimestamp,lastStartTimestamp,creationTimestamp', { signal })
    if (!state.ok) throw fault('Could not check the studio VM. Ask the studio operator to check Compute Engine access.', 503)
    const vm = await state.json()
    // The browser checks again if the OS is still shutting down when the first visitor arrives.
    if (['RUNNING', 'PROVISIONING', 'STAGING', 'PENDING', 'REPAIRING', 'PENDING_STOP', 'STOPPING'].includes(vm.status)) return
    if (vm.status !== 'TERMINATED') throw fault('The studio VM is ' + vm.status + '. Contact the studio operator.', 503)
    const submit = id => request(url + '/start?requestId=' + id, { method: 'POST', signal })
    let response = await submit(startRequestId(url, vm))
    if (response.ok) {
      if (!(await response.json()).error) return
      // Compute Engine may replay a completed, failed operation for the original request ID.
      response = await submit(randomUUID())
      if (response.ok && !(await response.json()).error) return
    }
    if (response.status === 409) return
    if (response.status === 400) {
      const failure = await response.json()
      if (failure.error?.errors?.some(error => error.reason === 'resourceNotReady')) return
    }
    throw fault('Compute Engine could not start the studio VM. Try again or contact the studio operator.', 503)
  }
  return () => {
    pending ??= start().catch(error => {
      if (error.status) throw error
      throw fault('Could not reach Compute Engine to start the studio. Try signing in again.', 503)
    }).finally(() => { pending = undefined })
    return pending
  }
}
