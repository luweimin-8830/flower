'use strict'
const crypto = require('node:crypto')
const { env, store, check, wire } = require('./store')
const { execute } = require('./operations')
const reads = new Set(
  'Health GetUserByOpenID GetFamilyList GetFamilyByOpenId GetImageByHash GetPlantByID GetPlantByFamilyID GetPlantsPaged GetTagByFamilyID GetTagByID GetCareByFamilyID GetCareByID GetPlantLogsByPlantID GetPlantLogsByFamilyID GetPlantLogByID CheckTodayActionExists PriceChart CareChart PieChart GetWeather ReminderPlant'.split(
    ' ',
  ),
)
async function handle(event, db, key, writable = false) {
  try {
    const input = event.body ?? event
    const { payload, signature } =
      typeof input === 'string'
        ? JSON.parse(event.isBase64Encoded ? Buffer.from(input, 'base64').toString() : input)
        : input
    check(
      key?.length >= 32 &&
        typeof payload === 'string' &&
        payload.length < 1048576 &&
        typeof signature === 'string' &&
        /^[a-f0-9]{64}$/.test(signature),
    )
    check(
      crypto.timingSafeEqual(
        crypto.createHmac('sha256', key).update(payload).digest(),
        Buffer.from(signature, 'hex'),
      ),
    )
    const { op, actor, ts, nonce, args } = JSON.parse(payload)
    check(Number.isInteger(ts) && Math.abs(Date.now() / 1000 - ts) <= 60 && /^[a-f0-9]{32}$/.test(nonce))
    if (op === 'Health') {
      await db.collection('flower_user').limit(1).field({ _id: true }).get()
      return { code: 'OK', data: env }
    }
    // End-to-end smoke test. No caller-supplied table, identity or record is used.
    if (op === 'VerifyTransaction') {
      check(actor === '' && process.env.FLOWER_DB_WRITES === 'gated')
      const tx = await db.startTransaction()
      const who = 'probe_' + nonce
      try {
        const s = store(tx, db)
        await s.replay(who, nonce, ts)
        await execute(s, who, 'CreateUser', [{ openId: who }])
        const family = await execute(s, who, 'CreateFamily', [{ ownerOpenId: who, name: 'probe' }])
        const tag = await execute(s, who, 'CreateTag', [
          { familyId: family.id, name: 'probe', color: '', sortOrder: 0 },
        ])
        const list = await execute(s, who, 'GetTagByFamilyID', [family.id])
        check(list.length === 1 && list[0].id === tag.id, 'FAILED')
      } finally {
        await tx.rollback()
      }
      check(!(await store(db, db).one('user', { open_id: who })), 'FAILED')
      return { code: 'OK', data: 'rolled_back' }
    }
    const worker = ['ClaimReminder', 'FinishReminder', 'ReminderPlant'].includes(op)
    check(typeof actor === 'string' && (worker ? actor === '' : actor.length > 0))
    const run = async (conn) => {
      const s = store(conn, db)
      if (!reads.has(op)) await s.replay(actor, nonce, ts)
      return wire(await execute(s, actor, op, args || []))
    }
    if (reads.has(op)) return { code: 'OK', data: await run(db) }
    check(writable === true || writable === 'gated', 'READ_ONLY')
    if (writable === 'gated') {
      const gate = await store(db, db).one('counters', { _id: 'cutover_v1' })
      check(gate?.enabled === true, 'READ_ONLY')
    }
    if (op === 'ClaimReminder') {
      const next = (await store(db, db).all('remind_task', { status: 0 }, 'remind_time', 'asc', 1))[0]
      if (!next || next.remind_time > require('./store').stamp()) return { code: 'OK', data: [] }
    }
    const tx = await db.startTransaction()
    try {
      if (writable === 'gated') {
        const gate = await store(tx, db).one('counters', { _id: 'cutover_v1' })
        check(gate?.enabled === true, 'READ_ONLY')
      }
      const data = await run(tx)
      await tx.commit()
      return { code: 'OK', data }
    } catch (err) {
      await tx.rollback().catch(() => {})
      throw err
    }
  } catch (e) {
    return { code: e.flowerCode || 'FAILED' }
  }
}
let db
exports.main = async (event) => {
  db ??= require('@cloudbase/node-sdk').init({ env }).database()
  const flag = process.env.FLOWER_DB_WRITES
  return handle(event, db, process.env.FLOWER_DB_SECRET, flag === 'gated' ? flag : flag === '1')
}
exports.handle = handle
