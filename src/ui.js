// Home lane tabs, the Today's picks countdown, the filter pills on budget pages and the copy-link buttons. No network, no storage.
(() => {
  // Phone nav: bring the current page's pill into view in the sideways row.
  const nav = document.querySelector('.bar nav');
  const here = nav && nav.querySelector('[aria-current]');
  if (here && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = here.parentElement.offsetLeft - 16;

  // Lane tabs: all panels are in the HTML; this shows one. Arrow keys move between tabs.
  const tabs = [...document.querySelectorAll('.tab[role="tab"]')];
  const select = (t, focus) => {
    for (const x of tabs) {
      const on = x === t;
      x.setAttribute('aria-selected', String(on));
      x.tabIndex = on ? 0 : -1;
      document.getElementById(x.getAttribute('aria-controls')).hidden = !on;
    }
    if (focus) t.focus();
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => select(t));
    t.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      select(tabs[(i + d + tabs.length) % tabs.length], true);
    });
  });
  if (tabs.length) {
    select(tabs.find((t) => t.getAttribute('aria-selected') === 'true') || tabs[0]);
    tabs[0].closest('section').classList.add('tabs-on');
  }

  // Countdown to the viewer's local midnight: chips each second, the hidden sentence each minute.
  const cd = document.querySelector('.countdown');
  if (cd) {
    const chips = cd.querySelectorAll('.cd');
    const text = document.getElementById('cd-text');
    let last = -1;
    const tick = () => {
      const now = new Date();
      const mid = new Date(now);
      mid.setHours(24, 0, 0, 0);
      const left = Math.max(0, Math.floor((mid - now) / 1000));
      const parts = [Math.floor(left / 3600), Math.floor((left % 3600) / 60), left % 60];
      parts.forEach((v, i) => { chips[i].textContent = String(v).padStart(2, '0'); });
      if (parts[1] !== last) {
        last = parts[1];
        text.textContent = 'New picks in ' + parts[0] + (parts[0] === 1 ? ' hour and ' : ' hours and ') + parts[1] + (parts[1] === 1 ? ' minute.' : ' minutes.');
      }
    };
    tick();
    setInterval(tick, 1000);
  }

  // Copy-link buttons (budget pages, finder results and the Secret Santa draw): copy data-url and say so in the status
  // beside the button, in the button's data-copied words when it has them.
  // Where the clipboard is blocked, the link shows in a box to copy by hand. Page buttons start hidden for no-script.
  for (const b of document.querySelectorAll('.copy-link[hidden]')) b.hidden = false;
  document.addEventListener('click', (e) => {
    const b = e.target instanceof Element && e.target.closest('.copy-link');
    if (!b) return;
    const row = b.parentElement;
    const status = row.querySelector('.copy-status');
    const byHand = () => {
      status.textContent = 'Copying was blocked. Select the link below and copy it.';
      let box = row.querySelector('.copy-url');
      if (!box) {
        box = document.createElement('input');
        Object.assign(box, { type: 'text', readOnly: true, className: 'copy-url', value: b.dataset.url });
        box.setAttribute('aria-label', 'Link for your group');
        row.append(box);
      }
      box.focus();
      box.select();
    };
    status.textContent = '';
    if (!navigator.clipboard) return byHand();
    navigator.clipboard.writeText(b.dataset.url).then(() => { status.textContent = b.dataset.copied || 'Link copied. Paste it in your group chat or email.'; }, byHand);
  });

  // Filter pills: "r:<recipient>" matches data-for, "a:<lo>-<hi>" overlaps data-ages. Without script every pick shows.
  const match = (c, f) => {
    if (!f) return true;
    const v = f.slice(2);
    if (f[0] === 'r') return (c.dataset.for || '').includes('|' + v + '|');
    const [lo, hi] = v.split('-').map(Number);
    const [a, b] = (c.dataset.ages || '').split('-').map(Number);
    return a <= hi && lo <= b;
  };
  for (const bar of document.querySelectorAll('.filters')) {
    const cards = [...bar.parentElement.querySelectorAll('.card')];
    const status = bar.querySelector('[role="status"]');
    bar.addEventListener('click', (e) => {
      const pill = e.target.closest('.fpill');
      if (!pill) return;
      for (const x of bar.querySelectorAll('.fpill')) x.setAttribute('aria-pressed', String(x === pill));
      let n = 0;
      for (const c of cards) {
        c.hidden = !match(c, pill.dataset.f);
        if (!c.hidden) n++;
      }
      status.textContent = n === 1 ? 'Showing 1 pick.' : 'Showing ' + n + ' picks.';
    });
  }
})();
