'use strict'
const crypto = require('node:crypto')
const env = 'cloud1-5gi2oim70d96d538'
const fail = (code) => {
  throw Object.assign(new Error(code), { flowerCode: code })
}
function check(ok, code = 'DENIED') {
  if (!ok) fail(code)
}
function id(n) {
  check(Number.isSafeInteger(n) && n > 0)
  return n
}
function stamp(value = Date.now()) {
  const d = new Date(value)
  check(Number.isFinite(+d))
  return new Date(+d + 28800000).toISOString().slice(0, 23).replace('T', ' ')
}
// The snapshot holds MySQL local wall times, decimal strings and legacy columns.
function wire(row) {
  if (row == null || typeof row !== 'object') return row
  if (Array.isArray(row)) return row.map(wire)
  const o = {}
  for (let [k, v] of Object.entries(row)) {
    if (k.startsWith('_') || k === 'deleted_at') continue
    if (
      typeof v === 'string' &&
      /^(created_at|updated_at|last_date_at|join_time|death_at|birthday|log_time|remind_time)$/.test(k) &&
      /^\d{4}-\d\d-\d\d /.test(v)
    )
      v = v.replace(' ', 'T') + '+08:00'
    if ((k === 'longitude' || k === 'latitude') && v != null) v = Number(v)
    o[k.replace(/_([a-z])/g, (_, c) => c.toUpperCase())] = wire(v)
  }
  return o
}
function store(db, root) {
  const col = (t) => db.collection('flower_' + t)
  async function all(t, filter = {}, order = '_id', direction = 'asc', limit = Infinity) {
    const out = []
    while (out.length < limit) {
      const n = Math.min(db === root ? 500 : 100, limit - out.length)
      const { data } = await col(t).where(filter).orderBy(order, direction).skip(out.length).limit(n).get()
      out.push(...data)
      if (data.length < n) break
    }
    return out
  }
  async function one(t, q) {
    return (await all(t, q, '_id', 'asc', 1))[0]
  }
  async function many(t, key, values, extra = {}) {
    const ids = [...new Set(values.filter((x) => x != null && x !== 0))]
    // Independent read batches may overlap. Keep transaction operations sequential.
    const batches = []
    const size = db === root ? 400 : 50
    for (let i = 0; i < ids.length; i += size) batches.push(ids.slice(i, i + size))
    const results = []
    let next = 0
    async function worker() {
      while (next < batches.length) {
        const i = next++
        results[i] = await all(t, { ...extra, [key]: root.command.in(batches[i]) })
      }
    }
    const concurrency = db === root ? 6 : 1
    await Promise.all(Array.from({ length: Math.min(batches.length, concurrency) }, worker))
    return results.flat()
  }
  async function patchAll(t, filter, fields) {
    // Abort the transaction on partial updates, including any platform batch limit.
    await col(t).where(filter).update(fields)
    check(!(await one(t, filter)), 'INCOMPLETE')
  }
  async function archiveFamily(fid, plantIds) {
    const now = stamp()
    const deleted = { deleted_at: now, updated_at: now }
    for (let i = 0; i < plantIds.length; i += 50) {
      await patchAll(
        'plant_log',
        { plant_id: root.command.in(plantIds.slice(i, i + 50)), deleted_at: null },
        deleted,
      )
    }
    for (const table of ['plant', 'tag', 'family_member'])
      await patchAll(table, { family_id: fid, deleted_at: null }, deleted)
    await patchAll('user', { current_family_id: fid }, { current_family_id: null })
  }
  async function doc(t, k) {
    try {
      const r = await col(t).doc(String(k)).get()
      return Array.isArray(r.data) ? r.data[0] : r.data
    } catch (e) {
      if (e.code !== 'DOCUMENT_NOT_FOUND') throw e
    }
  }
  async function get(t, k) {
    const row = await doc(t, id(k))
    check(row && row.deleted_at == null, 'NOT_FOUND')
    return row
  }
  async function patch(t, r, p) {
    if ('updated_at' in r) p.updated_at = stamp()
    const result = await col(t).doc(r._id).update(p)
    check(result.updated !== 0, 'NOT_FOUND')
    return { ...r, ...p }
  }
  async function add(t, fields) {
    const key = 'seq_' + t
    const counter = await doc('counters', key)
    const last = counter?.count ?? Math.max(1000000, (await all(t, {}, 'id', 'desc', 1))[0]?.id || 0)
    const next = id(last + 1)
    if (counter) await patch('counters', counter, { count: next })
    else await col('counters').add({ _id: key, count: next })
    const r = { _id: String(next), id: next, created_at: stamp(), ...fields }
    if (!['user', 'weather_cache', 'remind_task'].includes(t))
      Object.assign(r, { updated_at: r.created_at, deleted_at: null })
    await col(t).add(r)
    return r
  }
  async function replay(actor, nonce, ts) {
    const key = 'rpc_' + crypto.createHash('sha256').update(actor).digest('hex').slice(0, 24)
    const seen = await doc('counters', key)
    const recent = (seen?.recent || []).filter((e) => e.ts >= Date.now() / 1000 - 65)
    check(!recent.some((e) => e.nonce === nonce), 'DUPLICATE')
    recent.push({ ts, nonce })
    if (seen) await patch('counters', seen, { recent })
    else await col('counters').add({ _id: key, recent })
  }
  return { archiveFamily, col, all, one, many, get, patch, add, replay }
}
module.exports = { env, store, check, id, stamp, wire }
