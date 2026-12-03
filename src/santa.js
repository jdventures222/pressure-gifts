// The Secret Santa draw (/secret-santa/) and its reveal page (/secret-santa/reveal/). The names stay on the
// organizer's page and in each link's #fragment, which browsers never send to any server. Every node is built with
// textContent, so a name can never become markup. Nothing is stored and nothing goes over the network.
(() => {
  const MAX_HASH = 1000;
  const MAX_NAME = 40;
  // Control, surrogate, private-use and line-break characters, plus the invisible ones build.mjs refuses (format and
  // default-ignorable characters, the blank braille cell), less the joiners and variation selectors emoji and some
  // scripts need.
  const BAD = /[\p{Cc}\p{Cs}\p{Co}\p{Zl}\p{Zp}\u2800]|(?![\u200C\u200D\uFE0E\uFE0F])[\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
  // Every run of whitespace, the no-break space too, becomes one space.
  const tidy = (s) => s.replace(/[\p{White_Space}\p{Zs}]+/gu, ' ').trim();
  // Two names match when they differ only in case, compatibility form, spacing or those joiners.
  const key = (s) => tidy(s.normalize('NFKC').replace(/[\u200C\u200D\uFE0E\uFE0F]/g, '')).toLowerCase();
  // Text that reads like a phone number or a web or mail address, read on key(s) so joiners and full-width forms
  // can't hide it: 3 numbers anywhere, @ or a colon (or a look-alike), www, or a dot (or a look-alike) and an ending.
  // Spaces may sit between the dot and the ending only after 3 or more letters, so "J. de Vries" and "T. Ly" stay names.
  const linky = (s) => /\p{N}.*\p{N}.*\p{N}|[@:\u2236\uA789\u02F8\u0589]|www|(?:(?<=\p{L}{3})[.\u3002\uFF61\uA4F8\u2024] *|[.\u3002\uFF61\uA4F8\u2024])(?:com|net|org|info|biz|co|io|us|uk|ca|app|xyz|site|online|shop|store|link|me|ly|bar|gg|tv|ru|cn|de|top|club|live|click|gifts?)(?![\p{L}\p{N}\p{M}])/u.test(key(s));
  // More than 8 accent marks in a row, counted with the joiners taken out so they can't split a run.
  const stacked = (s) => /\p{M}{9}/u.test(s.replace(/[\u200C\u200D\uFE0E\uFE0F]/g, ''));
  const okName = (s) => typeof s === 'string' && s === tidy(s) && [...s].length <= MAX_NAME && key(s) !== '' && !BAD.test(s) && !linky(s) && !stacked(s);

  const $ = (id) => document.getElementById(id);
  const named = (s) => el('span', { translate: 'no' }, s);
  const el = (tag, attrs, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, v);
    n.append(...kids);
    return n;
  };
  const bandsOf = (n) => n.dataset.bands.split(' ').map(Number);

  // A link's payload: base64url of the UTF-8 JSON {"v":1,"g":giver,"r":receiver,"b":budget}.
  const pack = (o) => btoa(Array.from(new TextEncoder().encode(JSON.stringify(o)), (c) => String.fromCharCode(c)).join(''))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  // The payload in a #fragment, or null when anything about it is off.
  function unpack(hash, bands) {
    if (hash.length > MAX_HASH || !/^#[\w-]+$/.test(hash)) return null;
    try {
      const bytes = Uint8Array.from(atob(hash.slice(1).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
      const o = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      const ok = o !== null && typeof o === 'object' && Object.keys(o).sort().join() === 'b,g,r,v' && o.v === 1 &&
        okName(o.g) && okName(o.r) && key(o.g) !== key(o.r) && bands.includes(o.b);
      return ok ? o : null;
    } catch (e) {
      return null;
    }
  }

  // A whole number from 0 to n - 1. Values past the last whole multiple of n are drawn again, so none is favored.
  const rand = (n) => {
    const a = new Uint32Array(1);
    const limit = 4294967296 - (4294967296 % n);
    do crypto.getRandomValues(a); while (a[0] >= limit);
    return a[0] % n;
  };

  const form = $('santa-form');
  const reveal = $('reveal');
  if (form) {
    const bands = bandsOf($('santa'));
    const names = $('santa-names');
    const limit = $('santa-limit');
    const out = $('santa-out');
    // Once links exist, a draw control only shows the warning, and the warning's own button draws. Editing the
    // names or the limit takes the warning down, so the next draw shows it again.
    let again = null;
    let warns = [];
    const disarm = () => { for (const w of warns) w.replaceChildren(); };
    names.addEventListener('input', disarm);
    limit.addEventListener('change', disarm);
    const say = (field, msg) => {
      $(field.id + '-err').replaceChildren(...msg);
      if (msg.length) field.setAttribute('aria-invalid', 'true');
      else field.removeAttribute('aria-invalid');
      return !msg.length;
    };
    // The names, one per line, or the parts of what is wrong with them.
    function read() {
      const list = [];
      const seen = new Map();
      const lines = names.value.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const raw = lines[i].trim();
        if (!raw) continue;
        const at = 'Line ' + (i + 1);
        if (BAD.test(raw)) return { err: [at + ' has a hidden or control character. Type that name again.'] };
        const s = tidy(raw);
        if ([...s].length > MAX_NAME) return { err: [at + ' is over ' + MAX_NAME + ' characters. Shorten that name.'] };
        if (linky(s)) return { err: [at + ', ', named(s), ', looks like a phone number or web address. Type just the name.'] };
        if (stacked(s)) return { err: [at + ', ', named(s), ', stacks too many accent marks on one letter. Type that name again.'] };
        if (!okName(s)) return { err: [at + ' has a hidden or control character. Type that name again.'] };
        if (seen.has(key(s))) return { err: [at + ' repeats line ' + seen.get(key(s)) + '. Add a last initial so each name is different.'] };
        seen.set(key(s), i + 1);
        list.push(s);
      }
      if (list.length < 3) return { err: ['Add at least 3 names, one per line.'] };
      if (list.length > 40) return { err: ['That is ' + list.length + ' names. The draw takes up to 40.'] };
      return { list };
    }
    function draw(e) {
      e.preventDefault();
      if (again) {
        if (warns.some((w) => w.children.length)) return;
        const sure = el('button', { type: 'button', class: 'btn btn-outline' }, 'Draw new names anyway');
        sure.addEventListener('click', make);
        // The status starts empty and gets its text once it is in the page, so screen readers announce it.
        const status = el('span', { class: 'field-err', role: 'status' });
        warns[e.type === 'submit' ? 0 : 1].replaceChildren(status, sure);
        status.textContent = 'Drawing again makes a new set of links. Links you already sent belong to the old draw, so send each person their new link.';
        return;
      }
      make();
    }
    // Checks the names and the limit, then draws. When they are not right, any links already made stay.
    // Shuffle, then each person gives to the next one around the circle: nobody draws themselves, and each person
    // gives once and gets once. The rows keep the typed order, so the list itself shows nothing about the circle.
    function make() {
      const { list, err } = read();
      const b = Number(limit.value);
      const namesOk = say(names, err || []);
      const limitOk = say(limit, bands.includes(b) ? [] : ['Pick the group\'s spending limit.']);
      if (!namesOk || !limitOk) {
        disarm();
        (namesOk ? limit : names).focus();
        return;
      }
      const ring = list.slice();
      for (let i = ring.length - 1; i > 0; i--) {
        const j = rand(i + 1);
        [ring[i], ring[j]] = [ring[j], ring[i]];
      }
      const gets = new Map(ring.map((g, i) => [g, ring[(i + 1) % ring.length]]));
      const h = el('h2', { tabindex: '-1' }, list.length + ' links ready');
      warns = [el('p', { class: 'santa-warn' }), el('p', { class: 'santa-warn' })];
      again = el('button', { type: 'button', class: 'back' }, 'Draw again');
      again.addEventListener('click', draw);
      out.replaceChildren(warns[0], h,
        el('p', { class: 'santa-note' }, 'Send each person only their own link. Opening someone else\'s link shows who they drew. ' +
          'The draw is not saved, so copy every link before you leave this page.'),
        el('ul', { class: 'santa-links' }, ...list.map((g) => el('li', {},
          el('button', {
            type: 'button', class: 'btn btn-outline copy-link',
            'data-url': location.origin + '/secret-santa/reveal/#' + pack({ v: 1, g, r: gets.get(g), b }),
            'data-copied': 'Link copied. Send it only to ' + g + '.',
          }, el('span', {}, 'Copy ', named(g), '\'s link')), // one span: the button is a flex box with a gap
          el('span', { class: 'copy-status', role: 'status', translate: 'no' })))),
        warns[1], again);
      h.focus();
    }
    form.addEventListener('submit', draw);
  } else if (reveal) {
    const p = unpack(location.hash, bandsOf(reveal));
    if (!p) {
      reveal.replaceChildren(el('h2', {}, 'This link looks incomplete.'), el('p', {}, 'Ask your organizer to copy it again.'),
        el('p', { class: 'actions' }, el('a', { class: 'btn btn-outline', href: '/secret-santa/' }, 'Start a new draw')));
    } else {
      const tap = el('button', { type: 'button', class: 'btn btn-primary' }, 'Show who I drew');
      tap.addEventListener('click', () => {
        const h = el('h2', { class: 'santa-match', tabindex: '-1', translate: 'no' }, p.r);
        reveal.replaceChildren(el('p', { class: 'santa-kicker' }, named(p.g), ', you drew'), h,
          el('p', {}, 'Your group\'s limit is $' + p.b + '. Gift ideas at that limit are just below.'));
        $('santa-b' + p.b).hidden = false;
        h.focus();
      });
      reveal.replaceChildren(el('h2', {}, named(p.g), ', tap to see who you drew'), el('p', {}, 'Check that nobody else can see your screen first.'), tap);
    }
  }
})();
