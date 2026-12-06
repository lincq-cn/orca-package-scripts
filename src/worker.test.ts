// Runs src/worker.ts's activate(orca) with the orca object Orca passes, over a mock host.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

test('adds to the stored total and tells open panels', async () => {
  // The plugin manifest no longer grants storage:own (the final plugin does not store anything).
  // The template counter worker needs it until this file is deleted, so grant it in the mock.
  const host = mockHost({ storage: { total: 2 }, capabilities: ['storage:own'] })
  const worker = await mountWorker(main, { host })
  assert.deepEqual(await worker.request('counter.get'), { total: 2 })
  assert.deepEqual(await worker.request('counter.add', { by: 3 }), { total: 5 })
  assert.deepEqual(worker.posts, [{ event: 'counter.changed', payload: { total: 5 } }])
  assert.deepEqual(host.data().storage, { total: 5 })
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})
