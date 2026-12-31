import { describe, expect, it } from 'vitest'
import { feature } from './index.js'

describe('snapshot tool samples', () => {
  it('uses the saved snapshot ID when a new machine still has packets in flight', async () => {
    const paths: string[] = []
    const samples = await feature.samples(async (path) => {
      paths.push(path)
      if (paths.length === 1) return Response.json({ id: 'm_1' }, { status: 201 })
      if (paths.length === 2) return Response.json({ detail: 'snapshot: vsock packets in flight' }, { status: 409 })
      return Response.json({ id: 'snp_1' }, { status: 201 })
    })
    expect(paths).toEqual(['/api/v1/machines', '/api/v1/machines/m_1/snapshots', '/api/v1/machines/m_1/snapshots'])
    expect(samples.delete_snapshot).toEqual({ id: 'snp_1' })
  })

  it('surfaces unrelated conflicts without repeating the request', async () => {
    let calls = 0
    const samples = feature.samples(async () => {
      if (++calls === 1) return Response.json({ id: 'm_1' }, { status: 201 })
      return Response.json({ detail: 'unsupported runtime' }, { status: 409 })
    })
    await expect(samples).rejects.toThrow(/409.*unsupported runtime/)
    expect(calls).toBe(2)
  })

  it('stops if the machine remains busy', async () => {
    let calls = 0
    const samples = feature.samples(async () => {
      if (++calls === 1) return Response.json({ id: 'm_1' }, { status: 201 })
      return Response.json({ detail: 'snapshot: vsock packets in flight' }, { status: 409 })
    })
    await expect(samples).rejects.toThrow(/409.*packets in flight/)
    expect(calls).toBe(4)
  })

  it('does not request a snapshot without a machine ID', async () => {
    let calls = 0
    const samples = feature.samples(async () => {
      calls++
      return Response.json({ detail: 'no machine slots' }, { status: 429 })
    })
    await expect(samples).rejects.toThrow(/429.*no machine slots/)
    expect(calls).toBe(1)
  })
})
