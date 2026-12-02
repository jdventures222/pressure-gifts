// Swaps in the tracking ID for the channel a visitor came from (?ch=x, ?ch=reddit or ?ch=rd), at click time.
// The link stays a plain amazon.com/dp URL; only its tag changes.
(() => {
  const TAGS = {"x":"pressuregiftsx-20","reddit":"pressuregiftsrd-20"};
  const known = (c) => c === 'x' || c === 'reddit';
  const q = new URLSearchParams(location.search).get('ch');
  let ch = q === 'rd' ? 'reddit' : q;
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
