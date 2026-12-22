// The content script against a fake page: when does it report "media is playing"?
import assert from 'node:assert/strict';
import { report, t } from './harness.ts';

/** The slice of HTMLVideoElement the content script reads. */
class FakeVideo {
  muted = false;
  volume = 1;
  paused = false;
  ended = false;
  readyState = 4;
  currentTime = 5;
}

const page = { media: [] as FakeVideo[], pip: null as object | null };
const sent: boolean[] = [];
let ping = () => {}; // the repeating timer

Object.assign(globalThis, {
  HTMLVideoElement: FakeVideo,
  document: {
    querySelectorAll: () => page.media,
    get pictureInPictureElement() {
      return page.pip;
    },
    addEventListener: () => {}
  },
  window: { addEventListener: () => {} },
  setInterval: (fn: () => void) => {
    ping = fn;
  },
  chrome: {
    dom: { openOrClosedShadowRoot: (el: { root?: object }) => el.root ?? null },
    runtime: { sendMessage: (msg: { mediaPlaying: boolean }) => sent.push(msg.mediaPlaying) }
  }
});

await import('../src/content/heartbeat.ts');

/** What the worker believes after the next ping. */
const playing = () => {
  ping();
  return sent.at(-1);
};

await t('a video with sound counts, a muted or paused one does not', () => {
  const video = new FakeVideo();
  page.media = [video];
  assert.equal(playing(), true);
  video.muted = true;
  assert.equal(playing(), false);
  video.muted = false;
  video.paused = true;
  assert.equal(playing(), false);
});

await t('a Picture-in-Picture video counts while it plays, even muted', () => {
  const video = new FakeVideo();
  video.muted = true;
  page.media = [video];
  page.pip = video;
  assert.equal(playing(), true);
  video.paused = true;
  assert.equal(playing(), false, 'paused, so nobody is watching');
});

await t('a Picture-in-Picture video inside a web component is found', () => {
  const video = new FakeVideo();
  page.media = [];
  page.pip = { root: { pictureInPictureElement: video } }; // the page only shows the component
  assert.equal(playing(), true);
  video.paused = true;
  assert.equal(playing(), false);
});

report();
