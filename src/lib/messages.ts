// The messages the service worker answers, and the shape of each answer.
// Shared by the worker, the content script and the UI so both ends agree.

import type { Evaluation, SiteBlocks } from './blocksets.ts';
import type { PomodoroDay } from './db.ts';
import type { PomodoroConfig, PomodoroState } from './pomodoro.ts';

/** How often the content script repeats "media is playing", and how long the worker believes it. */
export const MEDIA_PING_MS = 10 * 1000;
export const MEDIA_TTL_MS = 3 * MEDIA_PING_MS;

/** The slice currently being timed, kept in chrome.storage.session. */
export interface Tracking {
  domain: string;
  path: string;
  tabId: number | undefined;
  startedAt: number;
}

export type PomodoroAction = 'get' | 'start' | 'pause' | 'skip' | 'reset';

/** A block set's status, plus the seconds used in its allowance window. */
export interface BlockStatus extends Evaluation {
  used: number;
}

export interface PomodoroSnapshot {
  state: PomodoroState;
  config: PomodoroConfig;
  blockSets: { id: string; name: string }[];
  today: PomodoroDay;
  now: number;
}

export interface Ok {
  ok: true;
}
export interface Failure {
  ok: false;
  error?: string;
}

export interface WorkerMessages {
  heartbeat: { request: { type: 'heartbeat'; mediaPlaying: boolean }; response: Ok | Failure };
  getCurrent: {
    request: { type: 'getCurrent' };
    response: { tracking: Tracking | null; todaySeconds: number; liveSeconds: number };
  };
  snooze: { request: { type: 'snooze'; domain: string; minutes?: number }; response: Ok };
  pomodoro: {
    request: { type: 'pomodoro'; action: PomodoroAction };
    response: Ok & PomodoroSnapshot;
  };
  blockStatus: {
    request: { type: 'blockStatus' };
    response: Ok & { now: number; sets: Record<string, BlockStatus>; siteBlocks: SiteBlocks };
  };
  lockdown: {
    request: { type: 'lockdown'; setId: string; minutes: number };
    response: (Ok & { until: number }) | Failure;
  };
  settingsChanged: { request: { type: 'settingsChanged' }; response: Ok };
  flushNow: { request: { type: 'flushNow' }; response: Ok };
}

export type MessageType = keyof WorkerMessages;
export type WorkerRequest = WorkerMessages[MessageType]['request'];
export type ResponseFor<R extends WorkerRequest> = WorkerMessages[R['type']]['response'];

/** Ask the worker. Resolves to null when it cannot answer (extension reloaded, worker gone). */
export const send = <R extends WorkerRequest>(payload: R): Promise<ResponseFor<R> | null> =>
  new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(payload, (res: ResponseFor<R> | undefined) => {
        void chrome.runtime.lastError;
        resolve(res || null);
      });
    } catch {
      resolve(null);
    }
  });
