import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../components/photoAlbum.vue', import.meta.url), 'utf8');
const script = source.split('<script>')[1].split('</script>')[0].replace(/^import .*$/gm, '');
const album = new Function('LazyPlantImage', script.replace('export default', 'return'))({});
const tick = () => new Promise(resolve => setImmediate(resolve));

function mount(active = true) {
    const storage = { familyId: 1, family: [{ id: 1 }, { id: 2 }] };
    const events = new Map(), requests = [];
    globalThis.uni = {
        getStorageSync: key => storage[key],
        setStorageSync: (key, value) => { storage[key] = value; },
        $on: (event, handler) => events.set(event, handler),
        $emit: event => events.get(event)?.(),
        $off: (event, handler) => {
            assert.equal(events.get(event), handler);
            events.delete(event);
        },
        previewImage: options => { uni.preview = options; }
    };
    globalThis.callContainer = (path, { familyId }) => {
        if (path === '/api/family/switch') return Promise.resolve({ code: 0 });
        assert.equal(path, '/api/plant/log/list');
        return new Promise(resolve => requests.push({ familyId, resolve }));
    };
    const vm = { ...album.data(), active, $nextTick: queueMicrotask };
    for (const [key, method] of Object.entries(album.methods)) vm[key] = method.bind(vm);
    for (const [key, get] of Object.entries(album.computed)) Object.defineProperty(vm, key, { get });
    album.mounted.call(vm);
    function activate(value) {
        vm.active = value;
        album.watch.active.call(vm, value);
    }
    return { vm, storage, requests, activate };
}

function log(day, name, count) {
    return { logTime: day, plant: { name }, images: Array.from({length: count},
        (_, id) => ({ id, url: name + id })) };
}

test('render 30 at a time across dates, filter all history and retain the list on tab changes', async () => {
    const { vm, requests, activate } = mount(false);
    assert.equal(requests.length, 0);
    activate(true);
    requests[0].resolve({code: 0, data: [log('2025-01-01','old',1863), log('2026-01-01','new',20)]});
    await tick();
    assert.deepEqual(vm.visibleGroups.map(g => g.photos.length), [20,10]);
    vm.onReachBottom();
    activate(false);
    activate(true);
    assert.equal(requests.length, 1);
    assert.deepEqual(vm.visibleGroups.map(g => g.photos.length), [20,40]);
    vm.previewImage('new1');
    assert.equal(uni.preview.current, 'new1');
    assert.equal(uni.preview.urls.length, 1883);
    vm.photoKeyword = 'old';
    vm[album.watch.photoKeyword]();
    assert.equal(vm.filteredPhotoCount, 1863);
    assert.equal(vm.visibleGroups[0].photos.length, 30);
    while (vm.visibleLimit < vm.filteredPhotoCount) vm.onReachBottom();
    assert.equal(vm.visibleGroups[0].photos.at(-1).url, 'old1862');
    album.beforeUnmount.call(vm);
});

test('switch once, clear old results and ignore an out-of-order response', async () => {
    const {vm, requests} = mount();
    requests[0].resolve({code: 0, data:[log('2026-01-01','first',2)]});
    await tick();
    uni.$emit('refreshHomeList');
    await tick();
    await vm.handleFamilyChange({detail:{value:1}});
    uni.$emit('familyChanged');
    assert.equal(vm.filteredPhotoCount, 0);
    assert.deepEqual(requests.map(r => r.familyId), [1,1,2]);
    requests[2].resolve({code: 0, data:[log('2026-01-01','second',1)]});
    await tick();
    requests[1].resolve({code: 0, data:[log('2026-01-01','first',2)]});
    await tick();
    assert.equal(vm.shareCoverUrl, 'second0');
});

test('defer hidden refreshes and merge repeated invalidations', async () => {
    const {vm, requests, activate, storage} = mount(false);
    storage.familyId = 2;
    uni.$emit('familyChanged');
    uni.$emit('refreshHomeList');
    uni.$emit('refreshHomeList');
    await tick();
    assert.equal(requests.length, 0);
    activate(true);
    vm.syncFamily();
    assert.deepEqual(requests.map(r => r.familyId), [2]);
    requests[0].resolve({code: 0, data:null});
    await tick();
    activate(false);
    activate(true);
    assert.equal(requests.length, 1);
});

test('page returns and late login share one guarded album request', async () => {
    const {vm, storage, requests, activate} = mount(false);
    storage.familyId = '';
    activate(true);
    assert.equal(requests.length, 0);
    storage.familyId = 1;
    uni.$emit('familyChanged');
    function show() {
        vm.syncFamily();
        album.onShow?.call(vm);
    }
    show();
    assert.equal(requests.length, 1);
    requests[0].resolve({code:0, data:[]});
    await tick();
    show();
    activate(false);
    show();
    assert.equal(requests.length, 1);
});

test('refresh during a request discards stale data and starts one follow-up', async () => {
    const {vm, requests} = mount();
    uni.$emit('refreshHomeList');
    uni.$emit('refreshHomeList');
    await tick();
    requests[0].resolve({code:0, data:[log('2026-01-01','old',2)]});
    await tick();
    assert.equal(vm.filteredPhotoCount, 0);
    assert.equal(requests.length, 2);
    requests[1].resolve({code:0, data:[log('2026-01-01','fresh',1)]});
    await tick();
    assert.equal(vm.shareCoverUrl, 'fresh0');
});
