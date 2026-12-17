export const imageLimitMB = 10;

export function choosePhotos(count) {
    return new Promise((success, fail) => wx.chooseMedia({
        count, mediaType: ['image'], sizeType: ['original', 'compressed'], fail,
        success(result) {
            if (result?.tempFiles?.length) success(result);
            else fail(new Error('未读取到照片'));
        }
    }));
}

export function reportImageErrors(errors) {
    if (!errors.length) return;
    uni.showModal({
        title: '未添加的图片',
        content: errors.join('\n'),
        showCancel: false
    });
}

export function selectionError(error) {
    const message = error?.errMsg || '';
    if (/cancel/i.test(message)) return [];
    if (/auth|permission|deny/i.test(message)) return ['请允许微信访问照片后重试。'];
    return ['选择或处理图片失败，请重新选择图片。'];
}

// 校验实际待上传文件，封面使用裁剪后的路径。仅在全部检查成功后更新页面。
export async function preparePhoto(path, size, callContainer) {
    const fs = wx.getFileSystemManager();
    if (!size) {
        const stat = await new Promise((success, fail) => fs.stat({ path, success, fail }));
        size = stat.stats.size;
    }
    if (!(size > 0)) throw new Error('无法读取图片大小');
    if (size > imageLimitMB * 1024 * 1024) {
        throw new Error('超过单张 ' + imageLimitMB + ' MB 限制，请取消勾选原图或选择较小的照片');
    }
    const info = await new Promise((success, fail) => wx.getImageInfo({ src: path, success, fail }));
    const { digest } = await new Promise((success, fail) => fs.getFileInfo({
        filePath: path, digestAlgorithm: 'sha256', success, fail
    }));
    const result = await callContainer('/api/image/check', { hash: digest });
    const data = result?.data;
    if (result?.code !== 0 || typeof data?.uploadRequired !== 'boolean' ||
        (!data.uploadRequired && (!data.id || !data.url))) {
        throw new Error('图片校验失败，请重试');
    }
    return {
        url: data.uploadRequired ? path : data.url,
        width: info.width, height: info.height, size,
        hash: digest, isUpload: data.uploadRequired, id: data.id
    };
}
