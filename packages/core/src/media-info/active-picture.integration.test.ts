import { it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withLoopbackUrl } from './loopback.js';
import {
  ACTIVE_PICTURE_TIMEOUT_MS,
  pictureReader,
  sampleActivePicture,
} from './active-picture.js';

// The standard runtime deliberately ships only ffprobe. Opt in on a machine
// with FFmpeg, cropdetect and libx264 to run these synthetic fixture tests.
const ffmpeg = process.env.ACTIVE_PICTURE_TEST_FFMPEG;

it('measures six synthetic files over the range reader', { skip: !ffmpeg }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'active-picture-'));
  const fixtures: [string, string, string[]][] = [
    ['scope', 'color=c=white:size=640x268:rate=24:duration=20,pad=640:360:0:46:black', ['2.39:1']],
    ['expanded', 'color=c=white:size=640x336:rate=24:duration=20,pad=640:360:0:12:black', ['1.90:1']],
    ['pillar', 'color=c=white:size=514x360:rate=24:duration=20,pad=640:360:62:0:black', ['1.43:1']],
    ['full', 'color=c=white:size=640x360:rate=24:duration=20', ['1.78:1']],
    ['variable', 'color=c=white:size=640x268:rate=24:duration=10,pad=640:360:0:46:black[a];color=c=white:size=640x336:rate=24:duration=10,pad=640:360:0:12:black[b];[a][b]concat=n=2:v=1:a=0', ['1.90:1', '2.39:1']],
    ['black', 'color=c=black:size=640x360:rate=24:duration=20', []],
  ];
  try {
    for (const [name, filter, expected] of fixtures) {
      const file = join(dir, `${name}.mp4`);
      execFileSync(ffmpeg!, [
        '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', filter,
        '-c:v', 'libx264', '-threads', '1', '-g', '24', '-pix_fmt',
        'yuv420p', '-movflags', '+faststart', file,
      ], { timeout: 30_000 });
      const size = (await stat(file)).size;
      const controller = new AbortController();
      const signal = AbortSignal.any([
        controller.signal, AbortSignal.timeout(ACTIVE_PICTURE_TIMEOUT_MS),
      ]);
      try {
        const result = await withLoopbackUrl(
          pictureReader({
            size,
            open: async (start, end, signal) =>
              createReadStream(file, { start, end: end - 1, signal }),
          }, controller, signal),
          (url) => sampleActivePicture(ffmpeg!, url, {
            index: 0, width: 640, height: 360, sar: 1, duration: 20,
          }, signal)
        );
        assert.deepEqual(result, expected, name);
      } finally {
        controller.abort();
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
