// The gift finder (three taps) and the name search, both over /assets/picks.json from this same site.
// Every node is built with textContent, never innerHTML, so catalog text cannot become markup.
(() => {
  const finder = document.getElementById('finder');
  const input = document.getElementById('q');
  if (!finder && !input) return;
  const src = (finder || input).dataset.src;
  let loading = null;
  const load = () => (loading ||= fetch(src).then((r) => {
    if (!r.ok) throw new Error(String(r.status));
    return r.json();
  }).catch((e) => { loading = null; throw e; }));

  const el = (tag, attrs, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, v);
    n.append(...kids);
    return n;
  };
  const words = (s) => s.replace(/-/g, ' '); // catalog slugs like food-and-drink read as words
  const cap = (s) => words(s).charAt(0).toUpperCase() + words(s).slice(1);
  const band = (b) => 'Under $' + b;

  function glyph(name, cls = 'glyph') {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', cls);
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const use = document.createElementNS(ns, 'use');
    use.setAttribute('href', '#g-' + name);
    svg.append(use);
    return svg;
  }

  // Same markup as the server-built card in src/render.mjs.
  function card(it, tag) {
    const buy = el('a', {
      class: 'buy', href: 'https://www.amazon.com/dp/' + it.a + '?tag=' + tag, 'data-asin': it.a,
      rel: 'sponsored nofollow noopener', target: '_blank',
    }, 'See it on Amazon', el('span', { class: 'vh' }, ': ' + it.t + ', opens in a new tab'), glyph('arrow', 'i'));
    const body = el('div', { class: 'body' }, el('span', { class: 'tag' }, it.c));
    if (it.i.length) body.append(el('p', { class: 'eb k-' + it.y }, words(it.i[0])));
    const checked = el('span', { class: 'checked' }, 'Checked ' + it.k);
    body.append(el('h3', {}, it.t), el('p', { class: 'blurb' }, it.d), el('p', { class: 'foot' }, checked, buy));
    const art = el('div', { class: 'art k-' + it.y, 'aria-hidden': 'true' }, el('span', { class: 'disc' }, glyph(it.y)));
    // photos: start (the build keeps these lines only when it was given a fresh --images file)
    if (it.p) {
      const m = it.p.medium;
      const l = it.p.large;
      art.setAttribute('class', 'art photo');
      art.replaceChildren(el('a', {
        class: 'pic', href: 'https://www.amazon.com/dp/' + it.a + '?tag=' + tag, 'data-asin': it.a,
        rel: 'sponsored nofollow noopener', target: '_blank', tabindex: '-1',
      }, el('img', {
        src: m.url, srcset: m.url + ' ' + m.width + 'w, ' + l.url + ' ' + l.width + 'w', sizes: '(max-width: 39.99rem) 6rem, 24rem',
        width: m.width, height: m.height, alt: '', decoding: 'async', loading: 'lazy',
      })));
    }
    // photos: end
    // hosted photos: start (kept only when some card shows a Wikimedia Commons photo, credited on /photo-credits/)
    if (it.o) {
      art.setAttribute('class', 'art photo');
      art.replaceChildren(el('a', {
        class: 'pic', href: 'https://www.amazon.com/dp/' + it.a + '?tag=' + tag, 'data-asin': it.a,
        rel: 'sponsored nofollow noopener', target: '_blank', tabindex: '-1',
      }, el('img', { src: it.o.src, width: it.o.width, height: it.o.height, alt: '', decoding: 'async', loading: 'lazy' })));
      checked.append(' · ', el('a', { class: 'credit', href: '/photo-credits/#p-' + it.a }, 'Photo credit'));
    }
    // hosted photos: end
    return el('li', { class: 'card', 'data-asin': it.a }, art, body);
  }

  // One card per ASIN: a gift listed in two lanes shows once.
  const unique = (items) => {
    const seen = new Set();
    return items.filter((it) => !seen.has(it.a) && seen.add(it.a));
  };

  // Most common values first, so the busiest choices lead.
  function top(items, key, n) {
    const counts = new Map();
    for (const it of items) for (const v of it[key]) counts.set(v, (counts.get(v) || 0) + 1);
    return [...counts].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).slice(0, n).map((e) => e[0]);
  }

  if (finder) {
    let data;
    let picks = {};
    let moved = false;
    const covers = (it, a) => it.g && it.g[0] <= a && a <= it.g[1];
    const pool1 = () => data.items.filter((it) => (picks.lane ? it.l === picks.lane : it.r.includes(picks.who)));
    const inBudget = () => pool1().filter((it) => it.b <= picks.budget);
    const pool3 = () => inBudget().filter((it) => (picks.age != null ? covers(it, picks.age) : !picks.interest || it.i.includes(picks.interest)));
    const button = (label, cls, fn) => {
      const b = el('button', { type: 'button', class: cls }, label);
      b.addEventListener('click', () => { moved = true; fn(); });
      return b;
    };

    function show(n, question, groups, back) {
      const h = el('h2', { tabindex: '-1', id: 'finder-q' }, question);
      const dots = el('ol', { class: 'dots', 'aria-hidden': 'true' },
        ...[1, 2, 3].map((i) => el('li', { class: i < n ? 'done' : i === n ? 'on' : 'todo' })));
      const kids = [el('div', { class: 'f-step' }, dots, el('p', { class: 'step' }, 'Step ' + n + ' of 3')), h];
      for (const g of groups) {
        if (!g.options.length) continue;
        if (g.label) kids.push(el('p', { class: 'row-label' }, g.label));
        kids.push(el('div', { class: 'options', role: 'group', 'aria-label': g.label || question },
          ...g.options.map(([label, fn]) => button(label, 'option', fn))));
      }
      if (back) kids.push(button('Back', 'back', back));
      finder.replaceChildren(...kids);
      sync();
      if (moved) h.focus();
    }

    function answerParams() {
      const p = new URLSearchParams();
      if (picks.lane || picks.who) p.set('for', picks.lane || picks.who);
      if (picks.budget) p.set('budget', picks.budget);
      if (picks.age != null) p.set('like', 'age-' + picks.age);
      else if ('interest' in picks) p.set('like', picks.interest || 'any');
      return p;
    }

    // The answers ride in the URL (?for=&budget=&like=) so a result set can be shared and reloaded. Other params stay.
    function sync() {
      const p = new URLSearchParams(location.search);
      for (const k of ['for', 'budget', 'like']) p.delete(k);
      for (const [k, v] of answerParams()) p.set(k, v);
      const q = p.toString();
      try { history.replaceState(null, '', location.pathname + (q ? '?' + q : '')); } catch (e) {}
    }

    // Reads the answers back from the URL. Each one must match the data, or the finder asks that step again.
    function restore() {
      const p = new URLSearchParams(location.search);
      const f = p.get('for');
      if (data.lanes.some((l) => l.id === f)) picks = { lane: f };
      else if (f && data.items.some((it) => it.r.includes(f))) picks = { who: f };
      else return false;
      const b = Number(p.get('budget'));
      if (!pool1().some((it) => it.b === b)) return step2(), true;
      picks.budget = b;
      const like = p.get('like') || '';
      const age = /^age-(\d{1,2})$/.exec(like);
      if (picks.lane === 'toys' ? age && inBudget().some((it) => covers(it, Number(age[1]))) : like === 'any' || inBudget().some((it) => it.i.includes(like))) {
        if (picks.lane === 'toys') picks.age = Number(age[1]);
        else picks.interest = like === 'any' ? null : like;
        results();
      } else step3();
      return true;
    }

    // A person a lane already covers ("Kid" beside "A kid") is left out of the person row.
    const COVERED = { kid: 'toys', 'home-cook': 'kitchen' };
    function step1() {
      picks = {};
      const people = top(data.items, 'r', 12).filter((r) => !data.lanes.some((l) => l.id === COVERED[r])).slice(0, 8);
      show(1, 'Who is it for?', [
        { label: 'Shopping for', options: data.lanes.map((l) => [l.label, () => { picks = { lane: l.id }; step2(); }]) },
        { label: 'Or pick a person', options: people.map((r) => [cap(r), () => { picks = { who: r }; step2(); }]) },
      ]);
    }

    function step2() {
      const bands = [...new Set(pool1().map((it) => it.b))].sort((x, y) => x - y);
      show(2, 'What is your budget?', [{ options: bands.map((b) => [band(b), () => { picks.budget = b; step3(); }]) }], step1);
    }

    function step3() {
      const pool = inBudget();
      const back = () => { delete picks.budget; step2(); };
      if (picks.lane === 'toys') {
        const ages = [];
        for (let a = 0; a <= 12; a++) if (pool.some((it) => covers(it, a))) ages.push(a);
        show(3, 'How old are they?', [{ options: ages.map((a) => [a === 0 ? 'Baby' : 'Age ' + a, () => { picks.age = a; results(); }]) }], back);
      } else {
        const options = top(pool, 'i', 10).map((i) => [cap(i), () => { picks.interest = i; results(); }]);
        options.push(['Not sure', () => { picks.interest = null; results(); }]);
        show(3, 'What are they into?', [{ options }], back);
      }
    }

    // Up to six picks at or under the budget, closest to the budget first, under a line that restates the answers.
    function results() {
      const list = unique(pool3().sort((x, y) => y.b - x.b)).slice(0, 6);
      const lane = data.lanes.find((l) => l.id === picks.lane);
      const answers = [
        ['For', lane ? lane.label : cap(picks.who)],
        ['Budget', band(picks.budget)],
        picks.age != null ? ['Age', picks.age === 0 ? 'Baby' : String(picks.age)] : ['Into', picks.interest ? cap(picks.interest) : 'Anything'],
      ];
      const change = el('a', { class: 'change', href: location.pathname }, 'Change answers');
      change.addEventListener('click', (e) => { e.preventDefault(); moved = true; step1(); });
      const h = el('h2', { tabindex: '-1', id: 'finder-q' }, list.length === 1 ? 'Your pick' : 'Your ' + list.length + ' picks');
      const kids = [el('div', { class: 'r-head' }, h, el('ul', { class: 'answers', 'aria-label': 'Your answers' },
        ...answers.map(([k, v]) => el('li', {}, el('span', {}, k), ' ' + v))), change),
        el('ul', { class: 'picks fit3' }, ...list.map((it) => card(it, data.tag)))];
      // The copied link carries the answers only, never ?ch=, so the group's clicks use the default tracking ID.
      kids.push(el('div', { class: 'share' },
        el('p', {}, picks.lane === 'gift-exchange' ? 'Running the exchange? Send everyone this link so the whole group sees the same picks.'
          : 'Shopping with someone? This link opens the same picks.'),
        el('button', { type: 'button', class: 'btn btn-outline copy-link', 'data-url': location.origin + location.pathname + '?' + answerParams() }, 'Copy the link'),
        el('span', { class: 'copy-status', role: 'status' })));
      const foot = el('div', { class: 'f-foot' }, button('Back', 'back', () => { delete picks.age; delete picks.interest; step3(); }));
      if (lane) foot.append(el('a', { href: '/' + lane.id + '/under-' + picks.budget + '/' }, 'See all ' + lane.noun.toLowerCase() + ' under $' + picks.budget));
      kids.push(foot);
      finder.replaceChildren(...kids);
      sync();
      if (moved) h.focus();
    }

    function start() {
      finder.replaceChildren(el('p', { class: 'status', role: 'status' }, 'Getting the picks ready.'));
      load().then((d) => { data = d; if (!restore()) step1(); }).catch(() => {
        finder.replaceChildren(
          el('p', { class: 'status', role: 'alert' }, 'The picks did not load. Check your connection and try again, or browse a budget page from the menu.'),
          button('Try again', 'back', start));
      });
    }
    start();
  }

  // Name search: every word must appear in the title. The status line is a short count and never repeats the query.
  if (input) {
    const MAX = 60;
    const out = document.getElementById('results');
    const status = document.getElementById('search-status');
    let timer = 0;
    out.classList.add('fit3');
    input.maxLength = MAX;
    function run() {
      const q = input.value.trim().toLowerCase();
      if (q.length < 3) {
        out.replaceChildren();
        status.textContent = 'Type at least 3 letters.';
        return;
      }
      const terms = q.split(/\s+/);
      load().then((d) => {
        if (input.value.trim().toLowerCase() !== q) return; // a newer keystroke will render
        const all = unique(d.items.filter((it) => terms.every((w) => it.t.toLowerCase().includes(w))));
        const hits = all.slice(0, 24);
        out.replaceChildren(...hits.map((it) => card(it, d.tag)));
        status.textContent = !all.length ? 'No gift names match. Try a shorter word, or browse by budget from the menu.'
          : all.length > hits.length ? 'Showing ' + hits.length + ' of ' + all.length + ' picks. Add a word to narrow it.'
            : all.length === 1 ? '1 pick matches.' : all.length + ' picks match.';
      }).catch(() => {
        status.textContent = 'Search did not load. Check your connection and try again.';
      });
    }
    input.value = (new URLSearchParams(location.search).get('q') || '').slice(0, MAX);
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 200); });
    input.form.addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(timer); run(); });
    run();
  }
})();
