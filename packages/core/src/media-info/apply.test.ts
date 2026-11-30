import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyActivePicture, layerMediaInfo } from './apply.js';
import { parseMediaInfo } from '../utils/media-info.js';
import type { ParsedFile } from '../db/schemas.js';

function makeParsedFile(overrides: Partial<ParsedFile> = {}): ParsedFile {
  return {
    languages: [],
    subtitles: [],
    audioTags: [],
    audioChannels: [],
    visualTags: [],
    ...overrides,
  };
}

describe('layerMediaInfo', () => {
  it('lets a confirmed-empty probe overwrite a stale guessed value', () => {
    const stale = makeParsedFile({ languages: ['Turkish', 'German'] });
    const probe = parseMediaInfo({ audio: [{ codec: 'aac' }] }); // no lang tag
    const applied = layerMediaInfo(stale, probe);
    assert.deepEqual(applied?.languages, []);
  });

  it('leaves the existing value alone when the probe has no opinion at all', () => {
    const stale = makeParsedFile({ languages: ['English'] });
    const applied = layerMediaInfo(stale, parseMediaInfo({}));
    assert.deepEqual(applied?.languages, ['English']);
  });

  it('merges a typical real probe over an existing file', () => {
    const existing = makeParsedFile({ languages: ['English'] });
    const probe = parseMediaInfo({
      audio: [{ codec: 'aac', lang: 'eng' }],
      subtitle: [{ lang: 'fre' }],
    });
    const applied = layerMediaInfo(existing, probe);
    assert.deepEqual(applied?.languages, ['English']);
    assert.deepEqual(applied?.subtitles, ['French']);
    assert.equal(applied?.mediaInfoQuality, 'probe');
  });
});

describe('applyActivePicture', () => {
  it('adds sorted ratios without overwriting existing tracks or mutating the input', () => {
    const parsedFile = makeParsedFile({ languages: ['English'] });
    const stream = { parsedFile };
    assert.equal(applyActivePicture(stream, {
      chapters: false,
      tracks: [],
      activeAspectRatios: ['2.39:1', '1.90:1', '2.39:1'],
    }), true);
    assert.deepEqual(stream.parsedFile.activeAspectRatios, ['1.90:1', '2.39:1']);
    assert.deepEqual(stream.parsedFile.languages, ['English']);
    assert.equal(parsedFile.activeAspectRatios, undefined);
    assert.equal(applyActivePicture(stream, { chapters: false, tracks: [] }), false);
    assert.deepEqual(stream.parsedFile.activeAspectRatios, ['1.90:1', '2.39:1']);
  });
});

