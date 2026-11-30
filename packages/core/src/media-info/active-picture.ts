import { execFile } from 'node:child_process';
import { pipeline, Transform } from 'node:stream';
import type { FileReader } from './loopback.js';
import type { MediaInfoRecord } from './record.js';

const POSITIONS = [0.1, 0.25, 0.4, 0.55, 0.7, 0.85];
const WINDOW_SECONDS = 1.5;
export const ACTIVE_PICTURE_TIMEOUT_MS = 15_000;
export const ACTIVE_PICTURE_READ_CAP = 32 * 1024 * 1024;
const MIN_FRAMES = 8;
const MIN_WINDOWS = 2;
const TOLERANCE = 0.025;

export interface PictureGeometry {
  index: number;
  width: number;
  height: number;
  sar: number;
  duration: number;
}

/** Select exactly the same primary video track as toWireMediaInfo. */
export function pictureGeometry(record: MediaInfoRecord): PictureGeometry | undefined {
  const video = [...record.tracks].sort((a, b) => a.index - b.index).find((track) => track.type === 'video');
  if (!video?.width || !video.height || !record.duration || !Number.isFinite(record.duration) || record.duration < 10) return;
  const sar = /^([1-9]\d*):([1-9]\d*)$/.exec(video.sampleAspectRatio ?? '');
  if (!sar) return; // Unknown or ambiguous orientation: do not guess.
  const ratio = Number(sar[1]) / Number(sar[2]);
  if (!Number.isFinite(ratio) || ratio < 0.1 || ratio > 10) return;
  return { index: video.index, width: video.width, height: video.height,
    sar: ratio, duration: record.duration };
}

function median(values: number[]): number {
  const ordered = [...values].sort((a, b) => a - b);
  const mid = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[mid] : (ordered[mid - 1] + ordered[mid]) / 2;
}

/** Reject tiny/asymmetric crops; these often come from fades and dark shots. */
export function windowRatio(stderr: string, g: PictureGeometry): number | undefined {
  const ratios: number[] = [];
  let observations = 0;
  for (const match of stderr.matchAll(/\bcrop=(-?\d+):(-?\d+):(-?\d+):(-?\d+)\b/g)) {
    observations++;
    const [w, h, x, y] = match.slice(1).map(Number);
    if (![w, h, x, y].every(Number.isSafeInteger) || w < g.width * 0.55 ||
        h < g.height * 0.55 || x < 0 || y < 0 || x + w > g.width || y + h > g.height) continue;
    if (Math.abs(g.width - w - 2 * x) > Math.max(4, g.width * 0.02) ||
        Math.abs(g.height - h - 2 * y) > Math.max(4, g.height * 0.02)) continue;
    const ratio = (w / h) * g.sar;
    if (Number.isFinite(ratio) && ratio >= 0.5 && ratio <= 4) ratios.push(ratio);
  }
  if (ratios.length < MIN_FRAMES) return;
  const center = median(ratios);
  const stable = ratios.filter((ratio) => Math.abs(ratio - center) <= TOLERANCE);
  return stable.length >= MIN_FRAMES && stable.length >= observations * 0.75
    ? median(stable) : undefined;
}

/** A ratio needs support from two independent windows, not just one scene. */
export function observedRatios(windows: number[]): string[] {
  const clusters: number[][] = [];
  for (const ratio of [...windows].sort((a, b) => a - b)) {
    if (!Number.isFinite(ratio) || ratio < 0.5 || ratio > 4) continue;
    const last = clusters.at(-1);
    if (last && ratio - last[0] <= TOLERANCE) last.push(ratio);
    else clusters.push([ratio]);
  }
  return [...new Set(clusters.filter((c) => c.length >= MIN_WINDOWS)
    .map((c) => `${median(c).toFixed(2)}:1`))];
}

/** Limits bytes forwarded to the optional subprocess across all of its seeks.
 * The underlying reader retains its existing independent upstream limits. */
export function pictureReader(file: FileReader, controller: AbortController, signal: AbortSignal): FileReader {
  let consumed = 0;
  return {
    ...file,
    open: async (start, end, rangeSignal) => {
      const combined = AbortSignal.any([rangeSignal, signal, controller.signal]);
      combined.throwIfAborted();
      const source = await file.open(start, end, combined);
      const counted = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          if (consumed + chunk.length > ACTIVE_PICTURE_READ_CAP) {
            const err = new Error('active picture read cap reached');
            done(err);
            controller.abort(err);
          } else {
            consumed += chunk.length;
            done(null, chunk);
          }
        },
      });
      pipeline(source, counted, () => undefined);
      return counted;
    },
  };
}

function sampleWindow(path: string, url: string, g: PictureGeometry, seconds: number,
  signal: AbortSignal): Promise<number | undefined> {
  return new Promise((resolve) => {
    execFile(path, [
      '-nostdin', '-hide_banner', '-loglevel', 'info', '-threads', '1',
      '-ss', seconds.toFixed(3), '-noautorotate',
      '-protocol_whitelist', 'http,tcp',
      '-format_whitelist', 'matroska,mov,mp4,m4a,3gp,3g2,mj2,mpegts,mpeg,avi,asf,flv,ogg,webm',
      '-i', url,
      '-map', `0:${g.index}`, '-an', '-sn', '-dn', '-t', String(WINDOW_SECONDS),
      '-filter_threads', '1', '-vf', 'cropdetect=mode=black:limit=0.094:round=2:reset_count=1',
      '-threads', '1', '-f', 'null', '-',
    ], { signal, timeout: 4_000, maxBuffer: 256 * 1024 }, (err, _stdout, stderr) => {
      resolve(err ? undefined : windowRatio(stderr, g));
    });
  });
}

/** Only an existing, trusted loopback reader may be used. No network lookups
 * or playback URL resolution are performed by this module. */
export async function sampleActivePicture(path: string, url: string, g: PictureGeometry,
  signal: AbortSignal): Promise<string[]> {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{32}$/.test(url)) return [];
  const windows: number[] = [];
  for (const position of POSITIONS) {
    if (signal.aborted) break;
    const result = await sampleWindow(path, url, g, g.duration * position, signal);
    if (result !== undefined) windows.push(result);
  }
  return observedRatios(windows);
}
