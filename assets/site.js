// Swaps in the tracking ID for the channel a visitor came from (?ch=x, reddit, pinterest, tiktok or youtube,
// or the short rd, pin, tt or yt), at click time. The link stays a plain amazon.com/dp URL; only its tag changes.
(() => {
  const TAGS = {"x":"pressuregiftsx-20","reddit":"pressuregiftsrd-20","pinterest":"pressuregiftspin-20","tiktok":"pressuregiftstt-20","youtube":"pressuregiftsyt-20"};
  const SHORT = { rd: 'reddit', pin: 'pinterest', tt: 'tiktok', yt: 'youtube' };
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const known = (c) => has(TAGS, c);
  const q = new URLSearchParams(location.search).get('ch');
  let ch = has(SHORT, q) ? SHORT[q] : q;
  try {
    if (known(ch)) sessionStorage.setItem('gf-ch', ch);
    else ch = sessionStorage.getItem('gf-ch');
  } catch (e) {}
  if (!known(ch)) return;
  const swap = (e) => {
    const a = e.target instanceof Element ? e.target.closest('a[data-asin]') : null;
    if (a) a.href = 'https://www.amazon.com/dp/' + a.dataset.asin + '?tag=' + TAGS[ch];
  };
  ['click', 'auxclick', 'contextmenu'].forEach((t) => document.addEventListener(t, swap, true));
})();
