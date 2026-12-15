'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { handle } = require('../index')
const { wire, stamp } = require('../store')
const key = crypto.randomBytes(32).toString('hex')
function sign(actor, op, args, ts = Math.floor(Date.now() / 1000)) {
  const payload = JSON.stringify({ actor, op, args, ts, nonce: crypto.randomBytes(16).toString('hex') })
  return { payload, signature: crypto.createHmac('sha256', key).update(payload).digest('hex') }
}
function fixture() {
  let rows = {}
  const command = { in: (ids) => new Set(ids) }
  function session(source) {
    return {
      collection(name) {
        assert(name.startsWith('flower_'))
        const table = (source[name] ??= {})
        return {
          where(q) {
            let list = Object.values(table).filter((r) =>
              Object.entries(q).every(([k, v]) => (v instanceof Set ? v.has(r[k]) : r[k] === v)),
            )
            return {
              update(p) {
                for (const r of list) Object.assign(r, p)
                return { updated: list.length }
              },
              orderBy(k, d) {
                list.sort((a, b) => (a[k] > b[k] ? 1 : a[k] === b[k] ? 0 : -1) * (d === 'asc' ? 1 : -1))
                return this
              },
              skip(n) {
                list = list.slice(n)
                return this
              },
              limit(n) {
                list = list.slice(0, n)
                return this
              },
              get() {
                return { data: list }
              },
            }
          },
          doc(k) {
            return {
              get: () => ({ data: [table[k]] }),
              update: (p) => {
                Object.assign(table[k], p)
                return { updated: 1 }
              },
              remove: () => delete table[k],
            }
          },
          add(row) {
            assert(!table[row._id])
            table[row._id] = row
          },
        }
      },
    }
  }
  return {
    command,
    collection: (name) => session(rows).collection(name),
    startTransaction() {
      const copy = structuredClone(rows)
      return {
        ...session(copy),
        async commit() {
          rows = copy
        },
        async rollback() {},
      }
    },
  }
}
test('signature, expiry, identity, worker isolation and read-only guard', async () => {
  const req = sign('u', 'CreateUser', [{ openId: 'u' }])
  const db = fixture()
  assert.equal((await handle(req, db, key)).code, 'READ_ONLY')
  for (const bad of [
    { ...req, payload: req.payload + ' ' },
    sign('u', 'GetFamilyList', [], 1),
    sign('', 'GetFamilyList', []),
    sign('u', 'ClaimReminder', []),
    sign('u', 'Unknown', []),
  ])
    assert.equal((await handle(bad, db, key, true)).code, 'DENIED')
  assert.equal((await handle(req, db, key, true)).code, 'OK')
  assert.equal((await handle(req, db, key, true)).code, 'DUPLICATE')
})
test('Shanghai dates, decimal coordinates and null prices', () => {
  assert.equal(stamp('2026-05-01T17:00:00Z'), '2026-05-02 01:00:00.000')
  assert.deepEqual(
    wire({ _id: '1', birthday: '2026-04-02 01:00:00.000000', price_cents: null, latitude: '12.1234567' }),
    { birthday: '2026-04-02T01:00:00.000000+08:00', priceCents: null, latitude: 12.1234567 },
  )
})
test('family, plants, tags, logs, charts, rollback and soft deletion', async () => {
  const db = fixture()
  const request = (actor, op, ...args) => handle(sign(actor, op, args), db, key, true)
  const call = async (op, ...args) => {
    const r = await request('alice', op, ...args)
    assert.equal(r.code, 'OK', op)
    return r.data
  }
  await call('CreateUser', { openId: 'alice' })
  const fam = await call('CreateFamily', { name: 'Garden', ownerOpenId: 'alice' })
  const familyId = fam.id
  assert.equal((await call('GetFamilyList', 'alice'))[0].memberCount, 1)
  assert.equal((await request('bob', 'GetPlantByFamilyID', familyId)).code, 'DENIED')
  const tag = await call('CreateTag', { familyId, name: 'green', color: '', sortOrder: 0 })
  const birthday = '2026-01-01T00:00:00+08:00'
  const options = { familyId, name: 'rose', birthday, priceCents: 0, desc: '', coverId: null }
  assert.equal((await request('alice', 'CreatePlant', { ...options, tags: [{ id: 3 }] })).code, 'DENIED')
  assert.equal((await call('GetPlantByFamilyID', familyId)).length, 0)
  const plant = await call('CreatePlant', { ...options, tags: [tag] })
  assert.equal((await call('GetPlantsPaged', familyId, false, 1, 1, tag.id, 'RO')).total, 1)
  assert.equal((await call('PriceChart', familyId, birthday, '2027-01-01'))[0].priceCents, 0)
  await call('UpdatePlant', plant.id, { price_cents: null }, null)
  assert.equal((await call('GetPlantByID', plant.id)).tags.length, 1)
  await call('UpdatePlant', plant.id, { death_at: birthday }, [])
  assert.equal((await call('GetPlantsPaged', familyId, true, 1, 5, 0, '')).plants[0].tags.length, 0)
  const image = await call('CreateImage', { hash: 'abc', url: 'test', width: 2, height: 3, size: 5 })
  await call(
    'BatchCreatePlantLogs',
    [{ plantId: plant.id, actionType: 'water', logTime: birthday, content: 'ok' }],
    [image.id],
  )
  const log = (await call('GetPlantLogsByFamilyID', familyId))[0]
  assert.equal(log.images[0].id, image.id)
  assert.equal((await call('CareChart', familyId, birthday, '2027-01-01'))[0].count, 1)
  await call('DeletePlantLogByID', log.id)
  assert.equal((await call('GetPlantLogsByPlantID', plant.id)).length, 0)
  await call('DeletePlant', plant.id)
  assert.equal((await request('alice', 'GetPlantByID', plant.id)).code, 'NOT_FOUND')
})
test('membership roles, sorting, reminders, daily deduplication and weather', async () => {
  const db = fixture()
  const req = (actor, op, ...args) => handle(sign(actor, op, args), db, key, true)
  const call = async (actor, op, ...args) => {
    const r = await req(actor, op, ...args)
    assert.equal(r.code, 'OK', op)
    return r.data
  }
  const alice = (...a) => call('alice', ...a)
  await alice('CreateUser', { openId: 'alice' })
  const { id: familyId } = await alice('CreateFamily', { ownerOpenId: 'alice', name: 'A' })
  await call('bob', 'CreateUser', { openId: 'bob' })
  await call('bob', 'CreateFamilyMember', { familyId, openId: 'bob', role: 'member', sortOrder: 0 })
  assert.equal((await req('bob', 'UpdateFamilyName', 'bob', familyId, 'B')).code, 'DENIED')
  assert.equal((await req('bob', 'DeleteFamilyWithData', familyId)).code, 'DENIED')
  await alice('UpdateFamilyName', 'alice', familyId, 'C')
  await alice('SwitchCurrentFamily', 'alice', familyId)
  await alice('UpdateFamilySortOrder', [familyId], 'alice')
  const f = (await alice('GetFamilyList', 'alice'))[0]
  assert.equal(f.name, 'C')
  assert.equal(f.memberCount, 2)
  const care = { familyId, name: '浇水', type: 'water', icon: '', color: '' }
  await alice('CreateDefaultCareActions', familyId, [care])
  await alice('CreateDefaultCareActions', familyId, [care])
  const cs = await alice('GetCareByFamilyID', familyId)
  assert.equal(cs.length, 1)
  await alice('UpdateCareSortOrder', [cs[0].id])
  const plant = await alice('CreatePlant', { familyId, name: 'A', birthday: new Date().toISOString() })
  const log = { plantId: plant.id, actionType: 'water', logTime: new Date().toISOString() }
  await alice('BatchCreatePlantLogs', [log], [])
  assert.equal((await req('alice', 'BatchCreatePlantLogs', [log], [])).code, 'DUPLICATE')
  await alice('AddReminder', {
    FamilyID: familyId,
    PlantID: plant.id,
    OpenID: 'alice',
    RemindTime: '2026-01-01T00:00:00+08:00',
  })
  const [task] = await call('', 'ClaimReminder')
  assert.equal(task.status, 3)
  assert.equal((await call('', 'ClaimReminder')).length, 0)
  await call('', 'FinishReminder', task.id, 1)
  await alice('AddWeather', { city: 'X', date: '2026-01-01', temperature: '20' })
  assert.equal((await alice('GetWeather', 'X', '2026-01-01')).temperature, '20')
  await alice('DeleteFamilyWithData', familyId)
  assert.deepEqual(await alice('GetFamilyList', 'alice'), [])
})
test('paging and chunked relation lookup across 100 documents', async () => {
  const db = fixture()
  const { store } = require('../store')
  const s = store(db, db)
  const ids = Array.from({ length: 1011 }, (_, i) => i + 1)
  for (const id of ids) await s.col('plant').add({ _id: String(id), id, family_id: 1, deleted_at: null })
  assert.equal((await s.all('plant', { family_id: 1 })).length, 1011)
  assert.equal(new Set((await s.many('plant', 'id', [...ids, ...ids])).map((p) => p.id)).size, 1011)
})
test('cutover blocks writes until enabled and allows signed rollback probes', async () => {
  const db = fixture()
  const previous = process.env.FLOWER_DB_WRITES
  process.env.FLOWER_DB_WRITES = 'gated'
  try {
    const req = sign('test', 'CreateUser', [{ openId: 'test' }])
    assert.equal((await handle(req, db, key, 'gated')).code, 'READ_ONLY')
    assert.equal((await handle(sign('', 'VerifyTransaction', []), db, key, 'gated')).data, 'rolled_back')
    await db.collection('flower_counters').add({ _id: 'cutover_v1', enabled: true })
    assert.equal((await handle(req, db, key, 'gated')).code, 'OK')
    assert.equal((await handle(sign('', 'ClaimReminder', []), db, key, 'gated')).data.length, 0)
  } finally {
    if (previous === undefined) delete process.env.FLOWER_DB_WRITES
    else process.env.FLOWER_DB_WRITES = previous
  }
})
