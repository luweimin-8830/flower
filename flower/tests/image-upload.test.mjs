import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const helpers = await import('data:text/javascript;base64,' +
    Buffer.from(read('../utils/imageUpload.js')).toString('base64'));
const MB = 1024 * 1024;

function mount(name, files = []) {
    const events = [], uploads = [];
    globalThis.uni = {
        showLoading: () => events.push('start'), hideLoading: () => events.push('end'),
        showModal: options => events.push(options), showToast: options => events.push(options),
        $emit() {}
    };
    globalThis.wx = {
        chooseMedia({ success, sizeType }) {
            assert.ok(sizeType.includes('original'));
            success({ tempFiles: files });
        },
        getFileSystemManager: () => ({
            getFileInfo: ({success, filePath}) => success({digest: filePath}),
            stat: ({success}) => success({stats:{size: 5 * MB}})
        }),
        getImageInfo: ({success}) => success({width:4000, height:3000}),
        vibrateShort() {},
        cloud: {uploadFile({filePath}) {
            uploads.push(filePath);
            return Promise.resolve({fileID:'cloud://test/' + filePath});
        }}
    };
    const bindings = {
        ...helpers, navBar:{}, careIcon:{}, loadingPage:{}, parsePlantPrice:()=>null,
        setTimeout:()=>{}, callContainer: async path => path === '/api/image/check'
            ? {code:0, data:{uploadRequired:true}} : {code:0, data:{id:1}}
    };
    const script = read('../pages/' + name + '/' + name + '.vue').split('<script>')[1].split('</script>')[0]
        .replace(/^import .*$/gm,'').replace('export default', 'return');
    const component = new Function(...Object.keys(bindings), script)(...Object.values(bindings));
    return {vm:{...component.data(), ...component.methods}, events, uploads};
}

test('accept original through 10 MB, report rejected positions after loading and upload unchanged paths', async () => {
    const {vm, events, uploads} = mount('logEdit', [10*MB+1, 6*MB, 10*MB].map((size,i) =>
        ({size, tempFilePath:'path'+i})));
    await vm.chooseImage();
    assert.deepEqual(events.slice(0,2), ['start','end']);
    assert.match(events[2].content, /第1张.*10 MB/);
    assert.equal(vm.uploadImages.length, 2);
    vm.plantId = 1;
    vm.formData.actionType = 'record';
    await vm.handleSave();
    assert.deepEqual(uploads, ['path1','path2']);
    assert.equal(events.at(-1).title, '保存成功');
});

test('cancel quietly but report permission failure', async () => {
    const {vm,events} = mount('logEdit');
    wx.chooseMedia = ({fail})=>fail({errMsg:'chooseMedia:fail cancel'});
    await vm.chooseImage();
    assert.deepEqual(events, []);
    wx.chooseMedia = ({fail})=>fail({errMsg:'chooseMedia:fail auth deny'});
    await vm.chooseImage();
    assert.match(events[0].content,/允许/);
});

test('failed file read does not block subsequent photos', async () => {
    const {vm,events} = mount('logEdit', ['bad','good'].map(tempFilePath=>({tempFilePath,size:MB})));
    const readInfo = wx.getImageInfo;
    wx.getImageInfo = opts => opts.src === 'bad' ? opts.fail({errMsg:'decode error'}) : readInfo(opts);
    await vm.chooseImage();
    assert.equal(vm.uploadImages[0].url,'good');
    assert.match(events.at(-1).content,/第1张/);
});

test('cover checks cropped size, retains previous selection and unlocks save after upload failure', async () => {
    const {vm,events} = mount('plantEdit', [{tempFilePath:'original',size:14*MB}]);
    wx.cropImage = ({success})=>success({tempFilePath:'crop'});
    await vm.uploadImages();
    assert.equal(vm.uploadImage.url,'crop');
    const previous = vm.uploadImage;
    delete wx.cropImage;
    await vm.uploadImages();
    assert.equal(vm.uploadImage,previous);
    assert.match(events.at(-1).content,/10 MB/);
    vm.plant.name = 'test';
    vm.$refs = {loading:{open(){}, close(){events.push('closed')}}};
    wx.cloud.uploadFile = ({fail})=>fail({errMsg:'network error'});
    await vm.save();
    assert.equal(vm.isSave,true);
    assert.equal(events.at(-2),'closed');
    assert.equal(events.at(-1).title,'封面上传失败');
});

test('empty picker result and a single oversized original always show feedback', async () => {
    const files = [];
    const {vm, events} = mount('logEdit', files);
    await vm.chooseImage();
    assert.equal(events[0].title, '未添加的图片');
    files.push({size:11*MB, tempFilePath:'big'});
    await vm.chooseImage();
    assert.equal(vm.uploadImages.length,0);
    assert.equal(events.at(-2),'end');
    assert.match(events.at(-1).content,/10 MB/);
});
