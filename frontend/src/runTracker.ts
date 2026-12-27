// Turns GPS points into distance and km splits. Points can arrive in batches
// (screen locked), so splits use the time of each point, not of the delivery.
// Pure functions, no React deps.

import { buildSplit, detectKmCrossing, haversineM } from './runMetrics';
import type { Coord, KmSplit } from './runMetrics';

const MIN_SEGMENT_M = 2;
const MAX_SEGMENT_M = 200;
const MAX_ACCURACY_M = 100;

export type GpsPoint = Coord & { accuracy?: number | null };

export type RunTrack = { coords: Coord[]; distanceKm: number; splits: KmSplit[] };

export const emptyTrack = (): RunTrack => ({ coords: [], distanceKm: 0, splits: [] });

/** iOS can mix in rough cell-tower fixes while in background: skip those. */
export function isUsablePoint(p: GpsPoint): boolean {
  return p.accuracy == null || p.accuracy <= MAX_ACCURACY_M;
}

/**
 * Adds a batch of points (oldest first). `elapsedSec` is the run time now, i.e.
 * at the newest point; earlier points are placed relative to it, which also
 * avoids comparing the GPS clock with the phone clock.
 */
export function addPoints(track: RunTrack, points: GpsPoint[], elapsedSec: number): RunTrack {
  if (points.length === 0) return track;
  const coords = [...track.coords];
  const splits = [...track.splits];
  let distanceKm = track.distanceKm;
  const newestTs = points[points.length - 1].timestamp;

  for (const p of points) {
    const last = coords[coords.length - 1];
    if (last) {
      const d = haversineM(last.lat, last.lng, p.lat, p.lng);
      if (d > MIN_SEGMENT_M && d < MAX_SEGMENT_M) distanceKm += d / 1000;
    }
    coords.push({ lat: p.lat, lng: p.lng, timestamp: p.timestamp, alt: p.alt ?? null });

    const prev = splits[splits.length - 1];
    const km = detectKmCrossing(distanceKm, prev?.km ?? 0);
    if (km > 0) {
      const prevTotal = prev?.totalSec ?? 0;
      const at = Math.floor(elapsedSec - Math.max(newestTs - p.timestamp, 0) / 1000);
      splits.push(buildSplit(km, Math.max(at, prevTotal + 1), prevTotal));
    }
  }
  return { coords, distanceKm, splits };
}

/** True when the last two segments were both covered at `minSpeedMs` or more. */
export function isMovingAgain(points: Coord[], minSpeedMs: number): boolean {
  if (points.length < 3) return false;
  const recent = points.slice(-3);
  return [1, 2].every(i => {
    const a = recent[i - 1], b = recent[i];
    const dt = (b.timestamp - a.timestamp) / 1000;
    return dt > 0 && haversineM(a.lat, a.lng, b.lat, b.lng) / dt >= minSpeedMs;
  });
}
