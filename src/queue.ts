import type { JobDetail, JobStatus, VehicleType, WaitEstimate } from './types.ts';

export const ALLOWED_TRANSITIONS: Record<JobStatus, readonly JobStatus[]> = {
  booked: ['arrived', 'cancelled', 'no_show'],
  arrived: ['washing'],
  washing: ['ready'],
  ready: ['collected'],
  collected: [],
  cancelled: [],
  no_show: [],
};

export const NEXT_PRIMARY_STATUS: Partial<Record<JobStatus, JobStatus>> = {
  booked: 'arrived',
  arrived: 'washing',
  washing: 'ready',
  ready: 'collected',
};

export const UNDO_WINDOW_MS = 5 * 60 * 1000;

export function canTransition(from: JobStatus, to: JobStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function canUndoJob(
  job: Pick<JobDetail, 'status' | 'last_event_id' | 'last_event_from' | 'last_event_to' | 'last_event_at'>,
  nowMs: number = Date.now(),
): boolean {
  if (!job.last_event_id || !job.last_event_from || !job.last_event_at) {
    return false;
  }
  if (job.last_event_to !== job.status) {
    return false;
  }
  const eventMs = new Date(job.last_event_at).getTime();
  if (Number.isNaN(eventMs)) {
    return false;
  }
  return nowMs - eventMs <= UNDO_WINDOW_MS;
}

/**
 * Sorts active queue jobs according to v1 spec rules:
 * - Arrived bookings whose slot has started go before waiting walk-ins.
 * - Otherwise order by arrival time (or slot start / booked time for not-yet-arrived).
 */
export function sortQueueJobs(jobs: JobDetail[], nowIso: string = new Date().toISOString()): JobDetail[] {
  const nowMs = new Date(nowIso).getTime();

  const isPriorityBooking = (j: JobDetail): boolean => {
    if (j.source !== 'online' || j.status !== 'arrived' || !j.slot_starts_at) {
      return false;
    }
    return new Date(j.slot_starts_at).getTime() <= nowMs;
  };

  const statusRank: Record<JobStatus, number> = {
    ready: 0,
    washing: 1,
    arrived: 2,
    booked: 3,
    collected: 4,
    no_show: 5,
    cancelled: 6,
  };

  return [...jobs].sort((a, b) => {
    const rankDiff = statusRank[a.status] - statusRank[b.status];
    if (rankDiff !== 0) {
      return rankDiff;
    }

    if (a.status === 'arrived' && b.status === 'arrived') {
      const aPrio = isPriorityBooking(a);
      const bPrio = isPriorityBooking(b);
      if (aPrio !== bPrio) {
        return aPrio ? -1 : 1;
      }
      const aArr = a.arrived_at ? new Date(a.arrived_at).getTime() : 0;
      const bArr = b.arrived_at ? new Date(b.arrived_at).getTime() : 0;
      return aArr - bArr;
    }

    if (a.status === 'booked' && b.status === 'booked') {
      const aStart = a.slot_starts_at ? new Date(a.slot_starts_at).getTime() : 0;
      const bStart = b.slot_starts_at ? new Date(b.slot_starts_at).getTime() : 0;
      if (aStart !== bStart) {
        return aStart - bStart;
      }
    }

    return a.token_no - b.token_no;
  });
}

function roundTo5(minutes: number): number {
  return Math.max(0, Math.round(minutes / 5) * 5);
}

/**
 * Remaining service minutes for a single job that is arrived or washing.
 */
export function remainingMinutesForJob(
  job: Pick<JobDetail, 'status' | 'service_duration_min' | 'started_at'>,
  nowMs: number = Date.now(),
): number {
  if (job.status === 'arrived') {
    return job.service_duration_min;
  }
  if (job.status === 'washing') {
    if (!job.started_at) {
      return job.service_duration_min;
    }
    const elapsedMin = Math.max(0, (nowMs - new Date(job.started_at).getTime()) / 60000);
    return Math.max(1, job.service_duration_min - elapsedMin);
  }
  return 0;
}

/**
 * Wait estimate per vehicle type:
 * Wait = remaining service minutes of vehicles ahead / bays for that type.
 * Range = 0.8x to 1.3x, rounded to 5 minutes.
 */
export function computeWaitEstimate(
  activeJobs: Pick<JobDetail, 'vehicle_type' | 'status' | 'service_duration_min' | 'started_at'>[],
  vehicleType: VehicleType,
  bays: number,
  nowMs: number = Date.now(),
): WaitEstimate {
  const safeBays = Math.max(1, bays);
  const relevant = activeJobs.filter(
    (j) => j.vehicle_type === vehicleType && (j.status === 'arrived' || j.status === 'washing'),
  );
  const totalRemaining = relevant.reduce((sum, j) => sum + remainingMinutesForJob(j, nowMs), 0);
  const rawMinutes = totalRemaining / safeBays;

  if (relevant.length === 0) {
    return {
      vehicles_ahead: 0,
      raw_minutes: 0,
      min_minutes: 0,
      max_minutes: 0,
    };
  }

  const minMinutes = roundTo5(rawMinutes * 0.8);
  const maxMinutes = Math.max(minMinutes, roundTo5(rawMinutes * 1.3));
  return {
    vehicles_ahead: relevant.length,
    raw_minutes: Math.round(rawMinutes),
    min_minutes: minMinutes,
    max_minutes: maxMinutes,
  };
}

/**
 * Computes expected ready time (ISO UTC) for a specific job that is currently arrived or washing.
 */
export function computeExpectedReadyIso(
  targetJob: JobDetail,
  activeJobs: JobDetail[],
  bays: number,
  nowIso: string = new Date().toISOString(),
): string | null {
  const nowMs = new Date(nowIso).getTime();
  if (targetJob.status !== 'arrived' && targetJob.status !== 'washing') {
    return null;
  }
  const safeBays = Math.max(1, bays);
  if (targetJob.status === 'washing') {
    const rem = remainingMinutesForJob(targetJob, nowMs);
    return new Date(nowMs + rem * 60000).toISOString();
  }

  const sorted = sortQueueJobs(
    activeJobs.filter(
      (j) => j.vehicle_type === targetJob.vehicle_type && (j.status === 'arrived' || j.status === 'washing'),
    ),
    nowIso,
  );
  let aheadMinutes = 0;
  for (const job of sorted) {
    if (job.id === targetJob.id) {
      break;
    }
    aheadMinutes += remainingMinutesForJob(job, nowMs);
  }
  const waitMin = aheadMinutes / safeBays + targetJob.service_duration_min;
  return new Date(nowMs + waitMin * 60000).toISOString();
}

export function computeMedian(values: number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return Math.round(sorted[mid]);
  }
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}
