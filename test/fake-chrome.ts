// A fake chrome API and clock for the suites that drive the service worker.
// Importing this file installs both, so import it before the worker.
import 'fake-indexeddb/auto';
import type { ResponseFor, WorkerRequest } from '../src/lib/messages.ts';

export const MIN = 60 * 1000;

/** The slice of chrome.tabs.Tab the worker reads. */
export interface FakeTab {
  id: number;
  url: string;
  active: boolean;
  audible: boolean;
}

type Listener = (...args: unknown[]) => unknown;
const listeners: Record<string, Listener[]> = {};
const on = (name: string) => ({
  addListener: (fn: Listener) => {
    (listeners[name] ||= []).push(fn);
  }
});
export const fire = async (name: string, ...args: unknown[]): Promise<void> => {
  for (const fn of listeners[name] || []) await fn(...args);
};

/** What the tests set up and read back. */
export const fake = {
  now: new Date().setHours(10, 0, 0, 0), // today at 10:00, as a timestamp
  tabs: [] as FakeTab[],
  tabUpdates: [] as { id: number; url: string }[],
  created: [] as string[],
  notifications: [] as { title: string; message: string }[],
  idleSeconds: 60, // Chrome's default
  alarms: {} as Record<string, { when?: number; periodInMinutes?: number }>,
  menus: [] as chrome.contextMenus.CreateProperties[]
};
Date.now = () => fake.now;

/** Does a tab match any of these "*://host/*" patterns? */
export const matches = (tab: { url: string }, patterns: string[]): boolean =>
  patterns.some((p) => {
    const host = p.replace('*://', '').replace('/*', '');
    const h = new URL(tab.url).hostname;
    return host.startsWith('*.') ? h.endsWith(host.slice(1)) : h === host;
  });

const session: Record<string, unknown> = {};

// The fake is deliberately partial, so it is only trusted as `typeof chrome` here.
globalThis.chrome = {
  storage: {
    session: {
      get: async (keys: string[]) =>
        Object.fromEntries(
          keys.filter((x) => x in session).map((x) => [x, structuredClone(session[x])])
        ),
      set: async (obj: Record<string, unknown>) => {
        Object.assign(session, structuredClone(obj));
      }
    }
  },
  tabs: {
    query: async (q: { active?: boolean; url?: string[] }) =>
      fake.tabs.filter((tab) => (!q.active || tab.active) && (!q.url || matches(tab, q.url))),
    create: async (props: { url: string }) => {
      fake.created.push(props.url);
    },
    // Real Chrome fires tabs.onUpdated when a tab is navigated, so the fake
    // must too - otherwise the block path is never exercised properly.
    update: async (id: number, props: { url: string }) => {
      fake.tabUpdates.push({ id, url: props.url });
      const tab = fake.tabs.find((x) => x.id === id);
      if (tab) tab.url = props.url;
      await fire('tabs.onUpdated', id, { url: props.url }, tab);
    },
    onActivated: on('tabs.onActivated'),
    onUpdated: on('tabs.onUpdated'),
    onRemoved: on('tabs.onRemoved')
  },
  windows: {
    WINDOW_ID_NONE: -1,
    getLastFocused: async () => ({ focused: true }),
    onFocusChanged: on('windows.onFocusChanged')
  },
  idle: {
    setDetectionInterval: (seconds: number) => {
      fake.idleSeconds = seconds;
    },
    onStateChanged: on('idle.onStateChanged')
  },
  alarms: {
    create: async (name: string, info: { when?: number; periodInMinutes?: number }) => {
      fake.alarms[name] = info;
    },
    clear: async (name: string) => {
      delete fake.alarms[name];
    },
    get: async (name: string) => fake.alarms[name],
    onAlarm: on('alarms.onAlarm')
  },
  action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
  notifications: {
    create: (o: { title: string; message: string }) => fake.notifications.push(o)
  },
  contextMenus: {
    removeAll: (cb?: () => void) => {
      fake.menus.length = 0;
      cb?.();
    },
    create: (props: chrome.contextMenus.CreateProperties, cb?: () => void) => {
      fake.menus.push(props);
      cb?.();
    },
    onClicked: on('contextMenus.onClicked')
  },
  runtime: {
    getURL: (p: string) => `chrome-extension://fake/${p}`,
    onInstalled: on('runtime.onInstalled'),
    onStartup: on('runtime.onStartup'),
    onMessage: on('runtime.onMessage')
  }
} as unknown as typeof chrome;

export const send = <R extends WorkerRequest>(msg: R) =>
  new Promise<ResponseFor<R>>((res) => fire('runtime.onMessage', msg, {}, res));

/** Simulate n minutes of browsing: the flush alarm fires once per minute. */
export async function browse(minutes: number): Promise<void> {
  for (let i = 0; i < minutes; i++) {
    fake.now += MIN;
    await fire('alarms.onAlarm', { name: 'dst-flush' });
  }
}
