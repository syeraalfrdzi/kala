// Block-page logic. Kept out of the HTML because the Manifest V3 Content
// Security Policy forbids inline scripts on extension pages.
const params = new URLSearchParams(location.search);
const domain = params.get('d') || '';
const back = params.get('from');
const $ = (id) => document.getElementById(id);

if (domain) $('domain').textContent = domain;

if (params.get('kind') === 'set') {
  // Blocked by a block set: a schedule, an allowance, a lockdown or a
  // pomodoro focus session. No snooze here - that is the point.
  const reasons = {
    site: ['Blocked for now', 'is blocked for now. You set this from the right-click menu.'],
    lockdown: ['Locked down', 'is locked down.'],
    focus: ['Focus session in progress', 'is blocked while your pomodoro focus session runs.'],
    period: ['Blocked right now', 'is blocked during this time period.'],
    limit: ['Time allowance used up', 'has used up its time allowance.']
  };
  const [title, tail] = reasons[params.get('r')] || reasons.period;
  $('title').textContent = title;
  document.title = title;
  $('lead').replaceChildren($('domain'), ` ${tail}`);

  const until = Number(params.get('t') || 0);
  const name = params.get('n') || '';
  const bits = [];
  if (name) bits.push(`Block set: ${name}.`);
  if (until > Date.now()) {
    const d = new Date(until);
    const sameDay = d.toDateString() === new Date().toDateString();
    const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const day = sameDay ? '' : ` on ${d.toLocaleDateString([], { weekday: 'long' })}`;
    bits.push(`Available again at ${time}${day}.`);
  }
  $('meta').textContent = bits.join(' ');

  $('snooze').hidden = true;
  if (back) {
    $('retry').hidden = false;
    $('retry').href = back;
  }
} else {
  const used = Number(params.get('u') || 0);
  const limit = Number(params.get('l') || 0);
  const fmt = (m) =>
    m >= 60
      ? m % 60
        ? `${Math.floor(m / 60)} hr ${m % 60} min`
        : `${Math.floor(m / 60)} hr`
      : `${m} min`;
  if (limit) {
    $('meta').textContent = `${fmt(Math.round(used))} used of a ${fmt(limit)} limit.`;
  }
  $('snooze').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'snooze', domain, minutes: 5 }, () => {
      if (back) location.replace(back);
      else history.back();
    });
  });
}
