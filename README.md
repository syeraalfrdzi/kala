# Kala

A Chromium extension that tracks how long you spend on each domain.
Built to close the gaps people complain about repeatedly in similar trackers.

[![CI](https://github.com/syeraalfrdzi/kala/actions/workflows/ci.yml/badge.svg)](https://github.com/syeraalfrdzi/kala/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![The Kala dashboard: total time, visits and busiest hour, with charts of time per domain, time by hour and the daily total](docs/dashboard.png)

## Features

**Tracking**

- **Time per domain and per page path**: the path depth is adjustable.
- **Visit counts**: shows how many times a day you open each site, not just the total time.
- **Video-aware**: video or audio playing with sound keeps counting even while
  you sit still. Muted background videos do not count.
- **Honest idle detection**: the clock stops when the window loses focus, the
  screen locks, or you are idle past a threshold you choose.

**Insights**

- **Live popup**: a timer for the current site and today's top five sites.
- **Dashboard**: daily trend and hour-of-day charts, plus top domains for
  Today, 7 days, 30 days or All time.
- **Sites tab**: search, built-in and custom categories with time per
  category, and paging.

**Staying in control**

- **Daily limits per site**: an early warning, a block page, and a 5 minute
  snooze.
- **Block sets**: block groups of sites on a schedule, after a time allowance,
  during a lockdown, or during Pomodoro focus.
- **Right-click menu**: block the current site, or set a daily limit for it,
  in two clicks.
- **Pomodoro timer**: adjustable focus and break lengths, optional auto-start,
  and a count of today's completed sessions.

**Your data**

- **100% local**: no account, no server, no telemetry, no network requests.
- **Export and import**: JSON backup and restore, plus CSV export.
- **Cleanup**: delete history per domain, ignore domains, prune old data
  automatically, or wipe everything.

Each feature is explained in more detail below.

## Getting started

Kala is not on the Chrome Web Store yet. You load it into the browser as an
unpacked extension. It takes about a minute.

### Quick install from a release

1. Download `kala-vX.Y.Z.zip` from the
   [latest release](https://github.com/syeraalfrdzi/kala/releases/latest).
2. Unzip it into a folder you will keep. The browser loads the extension from
   that folder every time.
3. Follow [step 4](#4-load-it-into-the-browser) below and pick the unzipped
   folder instead of `dist/`.

To build from source instead, follow the steps below.

### Requirements

- [Git](https://git-scm.com)
- [Bun](https://bun.com) 1.4 or later
- A Chromium browser (version 110 or later): Chrome, Edge, Brave, Opera,
  Vivaldi or Arc

### 1. Clone the repository

```bash
git clone https://github.com/syeraalfrdzi/kala.git
cd kala
```

### 2. Install dependencies

```bash
bun install
```

### 3. Build the extension

```bash
bun run build
```

This writes the ready-to-load extension into the **`dist/`** folder.

### 4. Load it into the browser

1. Open the extensions page:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
   - Brave: `brave://extensions`
2. Turn on **Developer mode** (top right in Chrome and Brave, left sidebar
   in Edge).
3. Click **Load unpacked**.
4. Pick the **`dist/`** folder, not the project root.
5. Optional: pin Kala from the puzzle-piece menu so the popup is one
   click away.

Kala starts tracking right away. Open the popup to see the live timer, or
right-click the toolbar icon and choose **Options** to open the dashboard.

### Updating

```bash
git pull
bun install
bun run build
```

Then click the reload button on the Kala card in the extensions page. Your
data is kept, because it lives in the browser and not in `dist/`. Keep the
project in the same folder: an unpacked extension's identity comes from its
path, so loading it from another folder starts with empty data.

## Why another time tracker

The four complaints that come up most often in reviews of popular trackers,
and what this one does about them:

| Complaint about other trackers                          | Here                                                     |
| ------------------------------------------------------- | -------------------------------------------------------- |
| Video watching time is recorded far lower than reality  | Playing media counts as active, even while you sit still |
| The domain list turns into clutter and can't be cleaned | Delete history per domain, or ignore a domain entirely   |
| Data is lost when you move or reinstall the browser     | Full JSON export/import, plus CSV export                 |
| History beyond three days is behind a paywall           | No paid tier, no account, no server                      |

Plus one number that is rarely there: **how many times** a day you open a site,
not just the total. Opening Instagram 40 times for 25 minutes is a different
problem from opening it once for 25 minutes.

## Pomodoro

The popup has a focus timer: 25 minutes of focus, a 5 minute break, and a
15 minute break after every fourth session. Every length is a free number of
minutes: type it into the popup while the timer is idle, or in
**Settings → Pomodoro**. When a phase ends, the next one waits for you to press
Start; turn on auto-start there to have it begin on its own. Before starting,
you can tick block sets in the popup to block during this run's focus sessions
(optional; the choice is remembered). A notification marks the end of each phase, and the
popup shows how many focus sessions you completed today (skipped ones do not
count).

It follows the same rules as the tracker: a phase is an end timestamp in
`chrome.storage.session` plus a one-shot alarm, so it keeps time with the
popup closed and the service worker asleep. Restarting the browser resets it.

## Sites tab

Every site in the selected range, with search, categories and paging.

- **Search** matches the domain, its category, or any of its page paths.
- **Categories**: well-known sites are sorted into Work, Learning, Social,
  Entertainment, News and Shopping out of the box; change any site from its
  row, or add your own category there. The chips above the table show time
  per category and filter the list.
- **Paging**: 10, 25, 50 or 100 rows per page.

## Block sets

The **Blocking** tab groups sites into block sets, in the manner of LeechBlock.
Each set has its own list of sites (subdomains included, `+site` for an
exception, `*` for everything) and blocks them:

- **on a schedule** — chosen days, inside time periods such as `0900-1700`;
- **after a time allowance** — N minutes per hour, day or week, shared by
  every site in the set; optionally only inside the time periods;
- **during a lockdown** — immediately, for as long as you say; it can be
  extended but not cancelled;
- **during pomodoro focus sessions**, if the set opts in.

A set can also lock its own settings while it is blocking. That lock lives in
the dashboard only: it is a speed bump, not a security boundary, and removing
the extension still removes the block.

The per-site daily limits (with snooze) are separate and keep working.

### Right-click menu

Right-click anywhere on a web page for two shortcuts, both acting on the
site you are on:

- **Block this site** — for 30 minutes, 1 hour, 2 hours, the rest of today,
  or always. A timed block cannot be cancelled or shortened and shows under
  "Blocked for now" on the Blocking tab; "Always" adds the site to a block
  set called "Blocked sites", which you can edit like any other.
- **Set a daily limit for this site** — 15 minutes to 2 hours a day,
  "Custom…" (opens the Sites tab on that site), or remove the limit.

## How it works

Manifest V3 has no persistent background page. Chrome kills the service worker
after roughly 30 seconds without an event, and laptop hibernation can kill it
instantly. Trackers built on `setInterval` quietly lose time because of this.
Four rules avoid it here:

1. **No `setInterval` in the service worker.** Durations always come from the
   difference between two timestamps, never from a running counter.
2. **State lives in `chrome.storage.session`,** not module variables, because
   module variables die with the worker.
3. **`chrome.alarms` wakes the worker every minute** to close the slice in
   progress. A worker death costs at most one minute of data.
4. **Implausible slices are clamped.** A gap over 90 seconds means something
   went wrong (sleeping laptop, system clock change), so it is not taken at
   face value.

The clock stops when the browser window loses focus, the screen locks, or you
go idle past the configured threshold — **except** when video or audio is
playing with sound (muted background videos do not count), which is the core
of the accuracy fix.

### Layout

```
src/
  background/index.ts   service worker: all tracking logic
  content/heartbeat.ts  one job: report media that is playing
  lib/db.ts             IndexedDB, daily aggregates, export/import
  lib/url.ts            URL or typed site -> domain, plus the page path
  lib/time.ts           local dates & duration formatting
  lib/pomodoro.ts       pomodoro state machine (pure functions)
  lib/blocksets.ts      block set rules, and the site matching the ignore list shares
  lib/categories.ts     site categories and the Sites-tab search
  lib/messages.ts       the worker's messages and their replies, typed
  ui/Dialog.tsx         the app's own confirm / prompt dialog
  popup/                live timer + pomodoro + top five sites
  dashboard/            stats, table, settings, data controls
public/
  manifest.json  blocked.html  blocked.js  icons/
icons/                  SVG masters for the icon; `bun run icons` renders the PNGs
```

### Data model

A daily aggregate rather than a raw visit log — so it grows slowly and never
needs automatic pruning. One row per `(date × domain)` and one per
`(date × domain + path)`:

```js
{ id: '2026-12-10|youtube.com', date, level: 'domain',
  domain: 'youtube.com', path: '',
  seconds, sessions, byHour: [24 numbers], firstAt, lastEndAt }
```

Query strings and fragments are never stored.

## Privacy

No network requests at all. No account, no telemetry, no analytics.
Everything sits in this browser's IndexedDB.

The honest consequence: wiping the browser profile wipes the data. A periodic
export from the **Data** tab is your only backup.

Permissions requested, and why:

| Permission      | Used for                                                                   |
| --------------- | -------------------------------------------------------------------------- |
| `tabs`          | reading the URL of the active tab, redirecting blocked tabs                |
| `storage`       | transient state + settings                                                 |
| `idle`          | noticing when you are away from the computer                               |
| `alarms`        | waking the service worker every minute, and at the end of a pomodoro phase |
| `notifications` | daily limit warnings, pomodoro phase changes, right-click confirmations    |
| `contextMenus`  | the "Block this site" and "Set a daily limit" right-click menu             |
| `<all_urls>`    | the content script that reports media playback state                       |

## Tests

```bash
bun run test
```

Use `bun run test`, not `bun test`: the suites are plain scripts, each run in
its own process because the fake Chrome API (`test/fake-chrome.ts`) is global,
and Bun's built-in test runner cannot run them.

The code is strict TypeScript. Vite only strips the types, so check them
separately:

```bash
bun run typecheck
```

Six suites, 93 checks, no browser required:

- `engine.test.ts` — URL parsing, time formatting, second accumulation,
  session counting, hourly distribution, export/import (`fake-indexeddb`).
- `limits.test.ts` — the daily-limit path end to end against a fake Chrome
  API: the 80% warning, the redirect to the block page, the clock stopping on
  that page, snooze, re-blocking once snooze lapses, blocking on navigation
  rather than a minute later, a raised limit, and midnight. Also the ignore
  list and the idle threshold.
- `pomodoro.test.ts` — the pomodoro state machine, then the worker path
  against a fake Chrome API: alarm scheduling, pause/resume, the rollover into
  a break, a missed alarm, skip, auto-start off, and reset.
- `blocksets.test.ts` — block set rules (site matching, periods,
  allowances), then the worker path: an allowance running out and coming
  back, a period starting, an exception, lockdown, pomodoro focus, and the
  right-click menu.
- `categories.test.ts` — built-in and user categories, subdomain
  inheritance, and search matching.
- `heartbeat.test.ts` — the content script against a fake page: which media
  counts as playing, Picture-in-Picture included.

## Contributing

Bug reports, ideas and pull requests are welcome. See
[CONTRIBUTING.md](CONTRIBUTING.md) for the development setup, commit
conventions, the pull request checklist and how releases are made.

## Not included

- Cross-device sync (deliberate: it needs a server, which would cost the
  privacy claim)
- Tracking desktop applications outside the browser

## License

[MIT](LICENSE) © 2026 SYERA AL-FARIDZI
