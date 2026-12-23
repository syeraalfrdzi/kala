// Content script: one job only — tell the service worker when video or audio
// is genuinely playing on this page.
//
// Without it, watching a two-hour film without touching the keyboard reads as
// idle and the time is lost. That is the most common complaint about trackers
// of this kind.
//
// It deliberately reads no page content, touches no forms, and sends no URLs.

import { MEDIA_PING_MS, send } from '../lib/messages.ts';

(() => {
  let lastSent: boolean | undefined; // what the worker was last told

  const isPlaying = (el: HTMLMediaElement): boolean =>
    !el.paused && !el.ended && el.readyState > 2 && el.currentTime > 0;

  /** The video in Picture-in-Picture. Inside a web component, the page only shows its host. */
  function pipVideo(): HTMLVideoElement | null {
    let el = document.pictureInPictureElement;
    while (el && !(el instanceof HTMLVideoElement)) {
      const root = chrome.dom.openOrClosedShadowRoot(el as HTMLElement);
      el = root?.pictureInPictureElement ?? null;
    }
    return el;
  }

  function isMediaPlaying(): boolean {
    const media = document.querySelectorAll<HTMLMediaElement>('video, audio');
    for (const el of media) {
      // Muted autoplay or looping background videos are decoration, not
      // something being watched, so they do not keep the clock running.
      if (!el.muted && el.volume > 0 && isPlaying(el)) return true;
    }
    // Picture-in-Picture was opened on purpose, so it counts even when muted.
    const pip = pipVideo();
    return !!pip && isPlaying(pip);
  }

  /** Tell the worker when playback starts or stops; `repeat` also repeats "playing". */
  function report(repeat = false): void {
    const playing = isMediaPlaying();
    if (playing === lastSent && !(repeat && playing)) return;
    lastSent = playing;
    send({ type: 'heartbeat', mediaPlaying: playing });
  }

  // Media events catch changes instantly; repeating keeps "playing" from going stale.
  for (const evt of ['play', 'pause', 'ended', 'emptied', 'volumechange']) {
    document.addEventListener(evt, () => report(), true);
  }
  document.addEventListener('visibilitychange', () => report(true));
  const timer = setInterval(() => report(true), MEDIA_PING_MS);
  window.addEventListener('pagehide', () => clearInterval(timer));
  report();
})();
