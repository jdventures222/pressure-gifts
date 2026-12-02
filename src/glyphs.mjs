// Small original line glyphs, one per interest family (the kitchen gets a few of its own), drawn on a 24 by 24 grid. Cards show the glyph a word in
// their title names, else the glyph of their first interest that matches a family; anything else gets the gift glyph.
export const GLYPHS = {
  gift: '<path d="M4 11h16v9H4zM3 7.5h18V11H3zM12 7.5V20M12 7.5C10.5 4 7 4 7.5 6.5S12 7.5 12 7.5zM12 7.5C13.5 4 17 4 16.5 6.5S12 7.5 12 7.5z"/>',
  cook: '<circle cx="9.5" cy="13" r="6"/><path d="M15.5 13H22"/>',
  drink: '<path d="M5 9h11v5.5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5zM16 11h1.5a2.5 2.5 0 0 1 0 5H16M8.5 3.5v3M12.5 3.5v3"/>',
  game: '<rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="9" cy="9" r=".9" fill="currentColor"/><circle cx="15" cy="15" r=".9" fill="currentColor"/><circle cx="12" cy="12" r=".9" fill="currentColor"/>',
  read: '<path d="M3 5.5h6a3 3 0 0 1 3 3V20a2.5 2.5 0 0 0-2.5-2.5H3zM21 5.5h-6a3 3 0 0 0-3 3V20a2.5 2.5 0 0 1 2.5-2.5H21z"/>',
  outdoors: '<path d="M2.5 19.5l6.5-11 4 6.5 2.5-3.5 6 8z"/>',
  music: '<path d="M9 17.5V5l11-2v12.5"/><circle cx="6.5" cy="17.5" r="2.5"/><circle cx="17.5" cy="15.5" r="2.5"/>',
  art: '<path d="M4 20l1-4.5L16 4.5l3.5 3.5L8.5 19zM13.5 7l3.5 3.5"/>',
  build: '<rect x="3.5" y="12.5" width="8" height="7.5"/><rect x="12.5" y="12.5" width="8" height="7.5"/><rect x="8" y="4.5" width="8" height="8"/>',
  science: '<path d="M9 3.5h6M10 3.5v6l-5 8.5a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-8.5v-6M7.5 15h9"/>',
  sport: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c3.5 3 3.5 14 0 17M12 3.5c-3.5 3-3.5 14 0 17"/>',
  tech: '<path d="M13.5 2.5L5 13.5h6.5l-1 8 8.5-11h-6.5z"/>',
  home: '<path d="M4 11l8-7 8 7v9H4zM10 20v-5.5h4V20"/>',
  care: '<path d="M12 3.5c3.6 4.3 6 7.7 6 10.6a6 6 0 0 1-12 0c0-2.9 2.4-6.3 6-10.6zM9.5 15a2.5 2.5 0 0 0 2.5 2.5"/>',
  plant: '<path d="M5 19.5C5 10.5 11 5 19.5 5c0 8.5-5.5 14.5-14.5 14.5zM5 19.5l7.5-7.5"/>',
  whisk: '<path d="M10.75 14.5h2.5v5.25a1.25 1.25 0 0 1-2.5 0zM10.75 14.5C6.5 11.5 7 2.75 12 2.75s5.5 8.75 1.25 11.75M11.4 14.5C9.6 11 10 4.5 12 2.75M12.6 14.5C14.4 11 14 4.5 12 2.75"/>',
  knife: '<path d="M9.5 14.5L19.75 4.25c1.5 3.5-.5 8.75-7 13.5zM9.5 14.5l1.5 1.5-4.75 4.75a1.06 1.06 0 0 1-1.5-1.5z"/>',
  flame: '<path d="M12 21.25c-3.75 0-6.25-2.6-6.25-6.1 0-3.4 2.5-5.15 3.6-8.15.6 1.9 1.5 3 2.65 3.6-.2-3.1.9-5.75 3.1-7.85.5 4 3.15 6.25 3.15 11.15 0 4.45-2.5 7.35-6.25 7.35zM12 21.25c-1.6 0-2.75-1.15-2.75-2.75 0-1.7 1.2-2.6 1.9-4 .45 1 1.05 1.6 1.85 1.9.25-1.1.7-2 1.35-2.65.7 1.25 1.15 2.45 1.15 3.85 0 2.2-1.3 3.65-3.5 3.65z"/>',
  jar: '<rect x="6.5" y="3" width="11" height="3.5" rx="1"/><path d="M7.5 6.5h9V8c1.4 1 2 2.3 2 4v6.5a2.5 2.5 0 0 1-2.5 2.5H8a2.5 2.5 0 0 1-2.5-2.5V12c0-1.7.6-3 2-4zM9 13.5h6"/>',
  // Interface glyphs (never chosen by glyphFor): the mark's bow, arrows, search and the stat chips.
  bow: '<path d="M12 10.5C10.4 6.3 5.2 4.9 4.2 7.3s3.3 4.1 7.8 3.2zM12 10.5c1.6-4.2 6.8-5.6 7.8-3.2s-3.3 4.1-7.8 3.2zM12 10.5l-3.6 8M12 10.5l3.6 8"/><circle cx="12" cy="10.5" r="1.5"/>',
  arrow: '<path d="M5 12h14M13.5 6.5L19 12l-5.5 5.5"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L20.5 20.5"/>',
  spark: '<path d="M10.5 3.5c.7 4.6 2.4 6.3 7 7-4.6.7-6.3 2.4-7 7-.7-4.6-2.4-6.3-7-7 4.6-.7 6.3-2.4 7-7zM18.5 15c.3 1.9 1 2.6 2.9 2.9-1.9.3-2.6 1-2.9 2.9-.3-1.9-1-2.6-2.9-2.9 1.9-.3 2.6-1 2.9-2.9z"/>',
  check: '<circle cx="12" cy="12" r="8.5"/><path d="M8.3 12.3l2.5 2.5 4.9-5.3"/>',
  list: '<path d="M9.5 7h10M9.5 12h10M9.5 17h10"/><circle cx="5" cy="7" r="1"/><circle cx="5" cy="12" r="1"/><circle cx="5" cy="17" r="1"/>',
};

// Title words name the product itself, so they win over the broader interests.
const TITLE_WORDS = [
  ['plant', /\b(?:botanicals?|orchids?|plants?|succulents?|flowers?|grow kit)\b/i],
  ['music', /\b(?:speakers?|earbuds|headphones|musical)\b/i],
  ['read', /\breading\b/i],
  ['game', /\bpuzzles?\b/i],
  ['tech', /\bcameras?\b/i],
  ['sport', /\bballs?\b/i],
  ['build', /\btrucks?\b/i],
  ['gift', /\bslinky\b/i],
];
// A food-and-drink pick draws the drink glyph only when its title names a drink; chocolate or a skillet cooks.
const DRINK_TITLE = /\b(?:teas?|coffees?|cocoa|mugs?|tumblers?|bottles?|wines?|cocktails?|brew\w*)\b/i;

// Kitchen tools named in a title draw the knife whatever their first interest is ("Scraper and Chopper").
const KITCHEN_TITLE_WORDS = [['knife', /\b(?:knife|knives|shears|peelers?|choppers?|zesters?|whetstones?)\b/i]];

const FAMILIES = [
  ['read', ['cookbook']],
  ['drink', ['coffee', 'tea', 'drink', 'wine', 'beer', 'cocktail', 'mug', 'brew']],
  ['whisk', ['bak']],
  ['knife', ['knife', 'knives']],
  ['flame', ['grill', 'bbq']],
  ['jar', ['storage']],
  ['cook', ['cook', 'kitchen', 'chef', 'food', 'snack', 'candy', 'treat']],
  ['game', ['game', 'puzzle', 'card', 'trivia', 'board', 'funny', 'joke']],
  ['read', ['book', 'read', 'writ', 'journal', 'story']],
  ['outdoors', ['outdoor', 'camp', 'hik', 'travel', 'nature']],
  ['music', ['music', 'sing', 'song', 'audio', 'speaker']],
  ['art', ['art', 'craft', 'draw', 'paint', 'color', 'creative']],
  ['build', ['build', 'block', 'stack', 'construct', 'baby', 'toddler', 'sensory']],
  ['science', ['science', 'stem', 'learn', 'math', 'code', 'coding', 'experiment']],
  ['sport', ['sport', 'ball', 'fitness', 'active', 'run', 'gym', 'ride']],
  ['tech', ['tech', 'gadget', 'phone', 'electronic', 'desk', 'office']],
  ['care', ['self-care', 'spa', 'bath', 'skin', 'lotion']],
  ['home', ['home', 'cozy', 'comfort', 'relax', 'decor', 'pretend']],
  ['plant', ['plant', 'garden', 'green']],
];

// Kitchen gadgets and storage read as kitchen tools, not as tech or a plain gift. The title is optional.
export function glyphFor(interests, lane, title = '') {
  for (const [name, re] of TITLE_WORDS) if (re.test(title)) return name;
  if (lane === 'kitchen') for (const [name, re] of KITCHEN_TITLE_WORDS) if (re.test(title)) return name;
  if (interests.includes('food-and-drink') && DRINK_TITLE.test(title)) return 'drink';
  for (const interest of interests) {
    const s = interest.toLowerCase();
    if (s === 'food-and-drink' && title) return 'cook'; // without a title, keep the old substring match
    for (const [name, words] of FAMILIES) {
      if (words.some((w) => s.includes(w))) return lane === 'kitchen' && name === 'tech' ? 'cook' : name;
    }
  }
  return lane === 'kitchen' ? 'cook' : 'gift';
}

// Stroke width is left to the stylesheet (default 1.5), so the mark and the tile bows can draw heavier.
export function sprite(names) {
  const symbols = [...names].sort().map((n) =>
    `<symbol id="g-${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">${GLYPHS[n]}</symbol>`);
  return `<svg class="sprite" aria-hidden="true" focusable="false">${symbols.join('')}</svg>`;
}
