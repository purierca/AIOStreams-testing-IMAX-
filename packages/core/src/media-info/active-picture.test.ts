import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { observedRatios, windowRatio, pictureGeometry, sampleActivePicture } from './active-picture.js';
import type { PictureGeometry } from './active-picture.js';

const g: PictureGeometry = { index: 0, width: 1920, height: 1080, sar: 1, duration: 100 };
const crops = (crop: string, n = 20) => Array(n).fill(`crop=${crop}`).join('\n');

describe('active picture sampling', () => {
  it('distinguishes scope, expanded, pillarboxed, and full canvas', () => {
    const cases = [['1920:804:0:138', 2.39], ['1920:1010:0:35', 1.9],
      ['1544:1080:188:0', 1.43], ['1920:1080:0:0', 1.78]] as const;
    for (const [crop, expected] of cases) {
      assert.equal(Number(windowRatio(crops(crop), g)?.toFixed(2)), expected);
    }
  });
  it('accounts for sample aspect ratio', () => {
    assert.equal(windowRatio(crops('1440:1080:0:0'), { ...g, width: 1440, sar: 4 / 3 }), 16 / 9);
  });
  it('rejects invalid, tiny, asymmetric and unstable crops', () => {
    for (const crop of ['-2:0:0:0', '200:200:0:0', '1920:804:0:0', '1920:1080:2:0']) {
      assert.equal(windowRatio(crops(crop), g), undefined);
    }
    assert.equal(windowRatio(crops('1920:804:0:138', 4), g), undefined);
    assert.equal(windowRatio(crops('1920:804:0:138', 10) + '\n' + crops('1920:1010:0:35', 10), g), undefined);
  });
  it('requires independent windows and returns numerically sorted ratios', () => {
    assert.deepEqual(observedRatios([2.39, 1.9, 2.389, 1.901, 1.78]), ['1.90:1', '2.39:1']);
    assert.deepEqual(observedRatios([1.9]), []);
    assert.deepEqual(observedRatios([2.39, 2.39, 1.9]), ['2.39:1']);
  });
  it('requires known SAR and selects the first video track', () => {
    const record = { chapters: false, duration: 60, tracks: [
      { type: 'audio' as const, index: 0 },
      { type: 'video' as const, index: 2, width: 1440, height: 1080, sampleAspectRatio: '4:3' },
      { type: 'video' as const, index: 3, width: 1920, height: 1080, sampleAspectRatio: '1:1' },
    ] };
    assert.deepEqual(pictureGeometry(record), { index: 2, width: 1440, height: 1080, sar: 4 / 3, duration: 60 });
    assert.equal(pictureGeometry({ ...record, tracks: [{ type: 'video', index: 0, width: 1920, height: 1080 }] }), undefined);
  });
  it('refuses arbitrary external URLs', async () => {
    assert.deepEqual(await sampleActivePicture('ffmpeg', 'https://example.com/movie', g, new AbortController().signal), []);
  });
});

it('honours cancellation before decoding', async () => {
  const controller = new AbortController();
  controller.abort();
  assert.deepEqual(await sampleActivePicture('ffmpeg',
    'http://127.0.0.1:1234/0123456789abcdef0123456789abcdef', g, controller.signal), []);
});

it('leaves an unknown result if FFmpeg is unavailable', async () => {
  assert.deepEqual(await sampleActivePicture('/not/an/ffmpeg/executable',
    'http://127.0.0.1:1234/0123456789abcdef0123456789abcdef', g, new AbortController().signal), []);
});
