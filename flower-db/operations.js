'use strict'
const { check, id, stamp } = require('./store')
const live = { deleted_at: null }
const ordered = (a, b) => a.sort_order - b.sort_order || a.id - b.id
const unique = (a) => [...new Set(a || [])].map(id)
const first = (r) => {
  check(r, 'NOT_FOUND')
  return r
}
function group(rows, key) {
  const map = new Map()
  for (const row of rows) {
    const k = row[key]
    if (!map.has(k)) map.set(k, [])
    map.get(k).push(row)
  }
  return map
}
const index = (rows) => new Map(rows.map((r) => [r.id, r]))
async function execute(s, actor, op, args) {
  const { all, one, many, get, add, patch, col } = s
  const [a, b, c, d, e, f] = args
  const user = async () => first(await one('user', { open_id: actor }))
  const soft = (t, r) => patch(t, r, { deleted_at: stamp() })
  const checked = new Map()
  async function member(fid) {
    if (!checked.has(id(fid))) {
      const m = await one('family_member', { family_id: fid, open_id: actor, ...live })
      check(m)
      await get('family', fid)
      checked.set(fid, m)
    }
    return checked.get(fid)
  }
  async function owned(t, n) {
    const row = await get(t, n)
    await member(row.family_id)
    return row
  }
  async function logByID(n) {
    const log = await get('plant_log', n)
    await owned('plant', log.plant_id)
    return log
  }
  async function families() {
    const links = await all('family_member', { open_id: actor, ...live })
    const ids = links.map((r) => r.family_id)
    const fs = index(await many('family', 'id', ids, live))
    const ms = group(await many('family_member', 'family_id', ids, live), 'family_id')
    return links
      .filter((r) => fs.has(r.family_id))
      .map((r) => ({
        ...fs.get(r.family_id),
        member_count: ms.get(r.family_id)?.length || 0,
        my_role: r.role,
        my_sort_order: r.sort_order,
        join_time: r.created_at,
      }))
      .sort((x, y) => x.my_sort_order - y.my_sort_order || x.id - y.id)
  }
  async function plants(fid) {
    await member(fid)
    return all('plant', { family_id: fid, ...live })
  }
  async function decorate(ps) {
    const links = await many(
      'plant_tags',
      'plant_id',
      ps.map((p) => p.id),
    )
    const tags = index(
      await many(
        'tag',
        'id',
        links.map((l) => l.tag_id),
        live,
      ),
    )
    const linksByPlant = group(links, 'plant_id')
    const images = index(
      await many(
        'image',
        'id',
        ps.map((p) => p.cover_id),
        live,
      ),
    )
    return ps.map((p) => ({
      ...p,
      cover: images.get(p.cover_id) || { url: '/static/default.svg', width: 100, height: 100 },
      tags: (linksByPlant.get(p.id) || [])
        .map((l) => tags.get(l.tag_id))
        .filter((t) => t && t.family_id === p.family_id),
    }))
  }
  async function withImages(logs) {
    const links = await many(
      'plant_log_images',
      'plant_log_id',
      logs.map((l) => l.id),
    )
    const imgs = index(
      await many(
        'image',
        'id',
        links.map((l) => l.image_id),
        live,
      ),
    )
    const byLog = group(links, 'plant_log_id')
    return logs
      .sort((x, y) => String(y.log_time).localeCompare(String(x.log_time)) || y.id - x.id)
      .map((l) => ({
        ...l,
        images: (byLog.get(l.id) || []).map((v) => imgs.get(v.image_id)).filter(Boolean),
      }))
  }
  async function relate(parent, ids, images = false) {
    const [table, left, right] = images
      ? ['plant_log_images', 'plant_log_id', 'image_id']
      : ['plant_tags', 'plant_id', 'tag_id']
    const values = unique(ids)
    const refs = await many(images ? 'image' : 'tag', 'id', values, live)
    check(refs.length === values.length && refs.every((r) => images || r.family_id === parent.family_id))
    const old = await all(table, { [left]: parent.id })
    for (const link of old) if (!values.includes(link[right])) await col(table).doc(link._id).remove()
    for (const n of values)
      if (!old.some((x) => x[right] === n))
        await col(table).add({ _id: parent.id + '_' + n, [left]: parent.id, [right]: n })
  }
  async function tagStats(fid) {
    const ps = await plants(fid)
    const tags = await all('tag', { family_id: fid, ...live })
    const links = await many(
      'plant_tags',
      'plant_id',
      ps.map((p) => p.id),
    )
    const byTag = group(links, 'tag_id')
    const stats = tags.sort(ordered).map((t) => ({ ...t, plant_count: byTag.get(t.id)?.length || 0 }))
    return { stats, other: ps.length - new Set(links.map((l) => l.plant_id)).size }
  }
  async function familyLogs(fid) {
    await member(fid)
    const ps = await all('plant', { family_id: fid })
    return many(
      'plant_log',
      'plant_id',
      ps.map((p) => p.id),
      live,
    )
  }
  async function care(r) {
    return add('care_action', {
      family_id: r.familyId,
      name: r.name,
      icon: r.icon,
      type: r.type,
      color: r.color,
      sort_order: r.sortOrder || 0,
    })
  }
  switch (op) {
    case 'GetUserByOpenID':
      check(a === actor)
      return user()
    case 'CreateUser': {
      check(a.openId === actor)
      return (
        (await one('user', { open_id: actor })) ||
        add('user', {
          open_id: actor,
          last_date_at: stamp(),
          remind_time: '08:00',
          current_family_id: null,
          name: '',
          phone: 0,
          longitude: '0',
          latitude: '0',
          city: '',
          adcode: '',
        })
      )
    }
    case 'UpdateUser':
    case 'UpdateUserLastLogin':
    case 'UpdateLocation': {
      const u = await user()
      if (op === 'UpdateLocation')
        return patch('user', u, {
          longitude: a.longitude.toFixed(7),
          latitude: a.latitude.toFixed(7),
          city: a.city,
          adcode: a.adcode,
        })
      check(u.id === (op === 'UpdateUser' ? a.id : a))
      return patch(
        'user',
        u,
        op === 'UpdateUser' ? { remind_time: a.remindTime } : { last_date_at: stamp() },
      )
    }
    case 'DeleteUser':
      check(false)
      break // No user-deletion endpoint exists.
    case 'GetFamilyByOpenId':
    case 'GetFamilyList': {
      check(actor === a)
      const list = await families()
      return op === 'GetFamilyList' ? list : first(list[0])
    }
    case 'CreateFamily': {
      check(a.ownerOpenId === actor)
      const u = await user()
      const family = await add('family', { owner_open_id: actor, name: a.name })
      await add('family_member', { family_id: family.id, open_id: actor, role: 'owner', sort_order: 0 })
      await patch('user', u, { current_family_id: family.id })
      return family
    }
    case 'CreateFamilyMember': {
      check(a.openId === actor && a.role === 'member')
      await get('family', a.familyId)
      await user()
      check(!(await one('family_member', { family_id: a.familyId, open_id: actor, ...live })), 'DUPLICATE')
      return add('family_member', {
        open_id: actor,
        family_id: a.familyId,
        role: 'member',
        sort_order: a.sortOrder,
      })
    }
    case 'SwitchCurrentFamily':
      check(a === actor)
      await member(b)
      return patch('user', await user(), { current_family_id: b })
    case 'UpdateFamilyName':
      check(a === actor && ['admin', 'owner'].includes((await member(b)).role))
      return patch('family', await get('family', b), { name: c })
    case 'UpdateFamilySortOrder':
      check(actor === b)
      for (const [i, fid] of a.entries()) await patch('family_member', await member(fid), { sort_order: i })
      return
    case 'DeleteFamilyWithData': {
      check((await member(a)).role === 'owner')
      const family = await get('family', a)
      const ps = await plants(a)
      await s.archiveFamily(
        a,
        ps.map((p) => p.id),
      )
      return soft('family', family)
    }
    case 'GetPlantByID':
      return (await decorate([await owned('plant', a)]))[0]
    case 'GetPlantByFamilyID':
    case 'GetPlantsPaged': {
      let ps = (await plants(a)).filter((p) => !!p.death_at === !!b)
      if (e) {
        const links = new Set((await all('plant_tags', { tag_id: id(e) })).map((r) => r.plant_id))
        ps = ps.filter((p) => links.has(p.id))
      }
      if (f) ps = ps.filter((p) => p.name.toLowerCase().includes(f.toLowerCase()))
      ps.sort((x, y) => String(y.created_at).localeCompare(String(x.created_at)) || y.id - x.id)
      const total = ps.length
      if (c > 0 && d > 0) ps = ps.slice((c - 1) * d, c * d)
      const data = await decorate(ps)
      return op === 'GetPlantsPaged' ? { plants: data, total } : data
    }
    case 'CreatePlant': {
      await member(a.familyId)
      if (a.coverId) await get('image', a.coverId)
      const plant = await add('plant', {
        family_id: a.familyId,
        name: a.name,
        desc: a.desc,
        cover_id: a.coverId,
        open_id: actor,
        price_cents: a.priceCents,
        birthday: stamp(a.birthday),
        death_at: null,
      })
      await relate(
        plant,
        (a.tags || []).map((r) => r.id),
      )
      return plant
    }
    case 'DeletePlant':
      return soft('plant', await owned('plant', a))
    case 'UpdatePlant': {
      const p = await owned('plant', a)
      check(
        Object.keys(b).every((k) =>
          ['price_cents', 'cover_id', 'name', 'desc', 'birthday', 'death_at'].includes(k),
        ),
      )
      if (b.cover_id) await get('image', b.cover_id)
      for (const k of ['birthday', 'death_at']) if (b[k]) b[k] = stamp(b[k])
      if (c != null) await relate(p, c)
      return patch('plant', p, b)
    }
    case 'GetTagByFamilyID':
      return (await tagStats(a)).stats
    case 'GetTagByID':
      return owned('tag', a)
    case 'CreateTag':
      await member(a.familyId)
      check(!(await one('tag', { family_id: a.familyId, name: a.name, ...live })), 'DUPLICATE')
      return add('tag', { name: a.name, color: a.color, sort_order: a.sortOrder, family_id: a.familyId })
    case 'UpdateTag':
      return patch('tag', await owned('tag', a), { name: b })
    case 'DeleteTag':
      return soft('tag', await owned('tag', a))
    case 'GetCareByID':
      return owned('care_action', a)
    case 'GetCareByFamilyID':
      await member(a)
      return (await all('care_action', { family_id: a, ...live })).sort(ordered)
    case 'CreateCareAction':
      await member(a.familyId)
      return care(a)
    case 'CreateDefaultCareActions':
      await member(a)
      if (!(await one('care_action', { family_id: a, ...live })))
        for (const r of b) {
          check(r.familyId === a)
          await care(r)
        }
      return
    case 'DeleteCareAction':
      return soft('care_action', await owned('care_action', a))
    case 'UpdateCareAction':
      return patch('care_action', await owned('care_action', a.id), {
        name: a.name,
        icon: a.icon,
        color: a.color,
        type: a.type,
      })
    case 'UpdateSortOrder':
    case 'UpdateCareSortOrder': {
      const t = op === 'UpdateSortOrder' ? 'tag' : 'care_action'
      for (const [i, n] of a.entries()) await patch(t, await owned(t, n), { sort_order: i })
      return
    }
    case 'GetImageByHash':
      return first(await one('image', { hash: a, ...live }))
    case 'CreateImage':
      return (
        (await one('image', { hash: a.hash, ...live })) ||
        add('image', { hash: a.hash, url: a.url, width: a.width, height: a.height, size: a.size })
      )
    case 'GetPlantLogsByPlantID':
      await owned('plant', a)
      return withImages(await all('plant_log', { plant_id: a, ...live }))
    case 'GetPlantLogsByFamilyID':
      return withImages(await familyLogs(a))
    case 'GetPlantLogByID':
      return (await withImages([await logByID(a)]))[0]
    case 'CheckTodayActionExists': {
      await owned('plant', a)
      return (await all('plant_log', { plant_id: a, action_type: b, ...live })).some((r) =>
        r.log_time?.startsWith(stamp().slice(0, 10)),
      )
    }
    case 'BatchCreatePlantLogs': {
      const ids = unique(a.map((r) => r.plantId))
      check(ids.length > 0 && ids.length === a.length, 'DUPLICATE')
      const selected = await many('plant', 'id', ids, live)
      check(selected.length === ids.length)
      for (const fid of new Set(selected.map((p) => p.family_id))) await member(fid)
      const today = stamp().slice(0, 10)
      const existing = await many('plant_log', 'plant_id', ids, { action_type: a[0].actionType, ...live })
      check(!existing.some((r) => r.log_time?.startsWith(today)), 'DUPLICATE')
      for (const r of a) {
        check(r.actionType === a[0].actionType)
        const entry = await add('plant_log', {
          plant_id: r.plantId,
          open_id: actor,
          log_time: stamp(r.logTime),
          content: r.content,
          action_type: r.actionType,
        })
        if (b?.length) await relate(entry, b, true)
      }
      return
    }
    case 'DeletePlantLogByID': {
      const log = await logByID(a)
      await relate(log, [], true)
      return soft('plant_log', log)
    }
    case 'UpdatePlantLog': {
      const log = await logByID(a.id)
      await relate(log, b, true)
      return patch('plant_log', log, {
        log_time: stamp(a.logTime),
        content: a.content,
        action_type: a.actionType,
      })
    }
    case 'PieChart': {
      const { stats, other } = await tagStats(a)
      const result = stats.filter((t) => t.plant_count).map((t) => ({ name: t.name, value: t.plant_count }))
      if (other > 0) result.push({ name: '其他', value: other })
      return result
    }
    case 'CareChart':
    case 'PriceChart': {
      const prices = op === 'PriceChart'
      const rows = prices ? await plants(a) : await familyLogs(a)
      const key = prices ? 'birthday' : 'log_time'
      const from = stamp(b),
        to = stamp(c)
      const groups = group(
        rows.filter((r) => r[key] >= from && r[key] < to),
        prices ? 'price_cents' : 'action_type',
      )
      if (prices) return [...groups].map(([price_cents, list]) => ({ price_cents, count: list.length }))
      return [...groups]
        .map(([action_type, list]) => ({ action_type, count: list.length }))
        .sort((x, y) => y.count - x.count)
        .slice(0, 10)
    }
    case 'GetWeather':
      return first(await one('weather_cache', { city: a, date: b }))
    case 'AddWeather':
      return add('weather_cache', {
        city: a.city,
        adcode: a.adcode,
        date: a.date,
        temperature: a.temperature,
        weather: a.weather,
        icon: a.icon,
        casts: a.casts,
      })
    case 'AddReminder':
      check(actor === a.OpenID)
      await member(a.FamilyID)
      if (a.PlantID) check((await owned('plant', a.PlantID)).family_id === a.FamilyID)
      return add('remind_task', {
        open_id: actor,
        family_id: a.FamilyID,
        plant_id: a.PlantID,
        remind_time: stamp(a.RemindTime),
        action_type: a.ActionType,
        content: a.Content,
        status: 0,
      })
    case 'ClaimReminder': {
      const next = (await all('remind_task', { status: 0 }, 'remind_time', 'asc', 1))[0]
      if (!next || next.remind_time > stamp()) return []
      return [await patch('remind_task', next, { status: 3 })]
    }
    case 'ReminderPlant': {
      const task = await get('remind_task', a)
      check(task.status === 3)
      return { name: (await get('plant', task.plant_id)).name }
    }
    case 'FinishReminder': {
      const task = await get('remind_task', a)
      check(task.status === 3 && [1, 2].includes(b))
      return patch('remind_task', task, { status: b })
    }
    default:
      check(false)
  }
}
module.exports = { execute }
