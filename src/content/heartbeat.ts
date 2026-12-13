// Content script: one job only — tell the service worker when video or audio
// is genuinely playing on this page.
//
// Without it, watching a two-hour film without touching the keyboard reads as
// idle and the time is lost. That is the most common complaint about trackers
// of this kind.
//
// It deliberately reads no page content, touches no forms, and sends no URLs.

import type { WorkerMessages } from '../lib/messages.ts';

(() => {
  const PING_MS = 10000;
  let lastSent: boolean | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;

  function isMediaPlaying(): boolean {
    const media = document.querySelectorAll<HTMLMediaElement>('video, audio');
    for (const el of media) {
      // Muted autoplay or looping background videos are decoration, not
      // something being watched, so they do not keep the clock running.
      if (el.muted || el.volume === 0) continue;
      if (!el.paused && !el.ended && el.readyState > 2 && el.currentTime > 0) return true;
    }
    // Picture-in-Picture still counts even when the tab is not visible.
    if (document.pictureInPictureElement) return true;
    return false;
  }

  function send(force = false): void {
    const playing = isMediaPlaying();
    if (!force && playing === lastSent) return;
    lastSent = playing;
    try {
      const message: WorkerMessages['heartbeat']['request'] = {
        type: 'heartbeat',
        mediaPlaying: playing
      };
      chrome.runtime.sendMessage(message, () => {
        void chrome.runtime.lastError; // worker asleep: ignore
      });
    } catch {
      /* extension context invalidated */
    }
  }

  function tick(): void {
    // Re-send periodically so the "playing" signal never goes stale.
    send(lastSent === true);
  }

  // Media events catch changes instantly; the timer keeps the signal fresh.
  for (const evt of ['play', 'pause', 'ended', 'emptied', 'volumechange']) {
    document.addEventListener(evt, () => send(true), true);
  }
  document.addEventListener('visibilitychange', () => send(true));

  timer = setInterval(tick, PING_MS);
  window.addEventListener('pagehide', () => clearInterval(timer));
  send(true);
})();
