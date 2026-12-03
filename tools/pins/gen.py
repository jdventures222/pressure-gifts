# Builds one 1000x1500 pin page per pin in static/pins/pins.json from the built site (read only); render.mjs draws them.
# Usage: python3 -I tools/pins/gen.py <dist> <work> [id ...]   (writes <work>/pages/<id>.html; default: every pin with no
# static/pins/<id>.png yet, so the drawn pins are never redrawn by accident)
import html
import json
import os
import re
import sys
from collections import Counter

dist, work, *ids = sys.argv[1:]
POOL = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'static', 'pins', 'pins.json')))
PNG = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'static', 'pins')
SITE = open(f'{dist}/finder/index.html').read()
SYMBOLS = ''.join(re.findall(r'<symbol id="g-[^"]+".*?</symbol>', SITE, re.S))
HEADS = {'gift-exchange': 'Gift exchange ideas', 'toys': 'Toy gift ideas', 'kitchen': 'Kitchen gift ideas'}
TONES = ['cranberry', 'tile-teal', 'plum', 'gold', 'evergreen', 'tangerine']  # src/render.mjs TONES
HUB_LINE = {'gift-exchange': 'by spending limit', 'toys': 'by budget and age', 'kitchen': 'by budget'}

CSS = '''
@font-face { font-family: "Bricolage Grotesque"; font-weight: 700 800; src: url(../fonts/bricolage-grotesque-latin.woff2) format("woff2"); }
@font-face { font-family: "Manrope"; font-weight: 400 800; src: url(../fonts/manrope-latin.woff2) format("woff2"); }
:root { --paper: #FFFBF5; --white: #FFFFFF; --ink: #15181E; --muted: #5B6270; --line: #E7E1D6; --teal: #256A70;
  --tile-teal: #2A747A; --cranberry: #C42238; --evergreen: #1B6642; --plum: #673C9C; --gold: #F5C33B; --tangerine: #F08A3C;
  --tangerine-deep: #A4511A; --display: "Bricolage Grotesque", sans-serif; --sans: "Manrope", sans-serif; }
* { box-sizing: border-box; }
html, body { margin: 0; width: 1000px; height: 1500px; overflow: hidden; }
body { color: var(--ink); font-family: var(--sans); -webkit-font-smoothing: antialiased;
  background: radial-gradient(900px 700px at 0 0, rgba(245, 195, 59, .10), transparent 70%), var(--paper); }
p, h1, h2 { margin: 0; }
.pin { display: flex; flex-direction: column; width: 1000px; height: 1500px; padding: 60px 64px 64px; }
.brand { display: flex; align-items: center; gap: 18px; font: 800 50px/1 var(--display); letter-spacing: -.025em; }
.brand b { color: var(--teal); font-weight: 800; }
.mark { display: grid; place-items: center; width: 72px; height: 72px; border-radius: 20px; background: var(--teal); color: #fff; box-shadow: inset 0 -4px 0 rgba(0, 0, 0, .22); }
.mark svg { width: 48px; height: 48px; stroke-width: 2; }
h1 { margin-top: 40px; font: 800 96px/1 var(--display); letter-spacing: -.025em; }
h1 em { position: relative; font-style: normal; color: var(--cranberry); }
h1 em svg { position: absolute; left: -2%; bottom: -16px; width: 104%; height: 24px; }
.tile { --rib: rgba(255, 255, 255, .17); --bow: rgba(255, 255, 255, .85); position: relative; isolation: isolate; overflow: hidden;
  height: 620px; margin-top: 44px; padding: 52px 60px; border-radius: 56px; box-shadow: inset 0 -8px 0 rgba(0, 0, 0, .12); }
.tile::before, .tile::after { content: ""; position: absolute; z-index: -1; background: var(--rib); }
.tile::before { top: 0; bottom: 0; right: 77px; width: 44px; }
.tile::after { left: 0; right: 0; bottom: 44px; height: 44px; }
.t-bow { position: absolute; right: 43px; bottom: 10px; width: 112px; height: 112px; color: var(--bow); stroke-width: 1.9; transform: rotate(-6deg); }
.t-eb { font: 800 38px/1.2 var(--sans); letter-spacing: .12em; text-transform: uppercase; }
.t-big { margin: 6px 0 14px; font: 800 280px/.9 var(--display); letter-spacing: -.035em; font-variant-numeric: tabular-nums; }
.t-big.words { margin: 14px 0 22px; font-size: 168px; line-height: .95; }
.t-line { max-width: 620px; font: 700 48px/1.2 var(--sans); text-wrap: balance; }
.tone-cranberry { background: var(--cranberry); color: #fff; } .tone-tile-teal { background: var(--tile-teal); color: #fff; }
.tone-plum { background: var(--plum); color: #fff; } .tone-evergreen { background: var(--evergreen); color: #fff; }
.tone-gold { background: var(--gold); color: var(--ink); } .tone-tangerine { background: var(--tangerine); color: var(--ink); }
.tile.tone-gold, .tile.tone-tangerine { --rib: rgba(255, 255, 255, .38); --bow: rgba(21, 24, 30, .55); }
.likes { display: flex; justify-content: center; gap: 34px; margin-top: 44px; }
.like { width: 268px; }
.art { --tint: #F8E5E7; --d: var(--cranberry); position: relative; display: grid; place-items: center; height: 220px; overflow: hidden; border-radius: 30px;
  background-color: var(--tint); background-image: radial-gradient(color-mix(in srgb, var(--d) 16%, transparent) 2px, transparent 2.8px); background-size: 22px 22px; background-position: 11px 11px; }
.art::before { content: ""; position: absolute; width: 184px; aspect-ratio: 1; border: 2.5px dashed color-mix(in srgb, var(--d) 28%, transparent); border-radius: 50%; }
.art::after { content: ""; position: absolute; right: -12%; bottom: -30%; width: 55%; aspect-ratio: 1; border-radius: 50%; background: rgba(255, 255, 255, .45); }
.disc { position: relative; z-index: 1; display: grid; place-items: center; width: 128px; height: 128px; border-radius: 50%; background: #fff;
  box-shadow: 0 2px 0 rgba(21, 24, 30, .04), 0 22px 40px -24px color-mix(in srgb, var(--d) 70%, transparent); }
.disc svg { width: 64px; height: 64px; color: var(--d); stroke-width: 1.6; }
.k-game, .k-music, .k-care { --tint: #EDE8F3; --d: var(--plum); }
.k-cook, .k-drink, .k-home, .k-whisk, .k-knife, .k-flame, .k-jar { --tint: #FDF1E8; --d: var(--tangerine-deep); }
.k-read, .k-science, .k-tech { --tint: #E5EDEE; --d: var(--teal); }
.k-outdoors, .k-sport, .k-plant { --tint: #E4EDE8; --d: var(--evergreen); }
.k-art, .k-gift { --tint: #F8E5E7; --d: var(--cranberry); }
.k-build { --tint: #FEF8E8; --d: var(--ink); }
.like p { margin-top: 14px; text-align: center; font: 700 30px/1.2 var(--sans); text-wrap: balance; }
.foot { display: flex; align-items: center; justify-content: space-between; margin-top: auto; }
.cta { display: inline-flex; align-items: center; gap: 16px; height: 104px; padding: 0 48px 4px; border-radius: 999px; color: #fff; font: 800 40px/1 var(--sans);
  background: var(--cranberry); box-shadow: inset 0 -6px 0 rgba(0, 0, 0, .22); }
.cta.teal { background: var(--teal); }
.cta svg { width: 44px; height: 44px; stroke-width: 2.2; }
.url { font: 800 34px/1 var(--sans); }
/* finder */
.panel { position: relative; margin-top: 44px; padding: 56px 60px 60px; border-radius: 56px; color: #fff; background-color: var(--ink);
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='144' height='144' viewBox='0 0 72 72'%3E%3Cg fill='none' stroke='%23fff' stroke-opacity='.07' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M18 17c-2-5-8.5-6.8-9.8-3.8S12.4 18.3 18 17zm0 0c2-5 8.5-6.8 9.8-3.8S23.6 18.3 18 17zm0 0l-4.5 9.5M18 17l4.5 9.5M54 53c-2-5-8.5-6.8-9.8-3.8S48.4 54.3 54 53zm0 0c2-5 8.5-6.8 9.8-3.8S59.6 54.3 54 53zm0 0l-4.5 9.5M54 53l4.5 9.5'/%3E%3C/g%3E%3C/svg%3E"); }
.panel .eb { color: var(--gold); font: 800 32px/1.2 var(--sans); letter-spacing: .12em; text-transform: uppercase; }
.panel h2 { margin-top: 18px; font: 800 66px/1.02 var(--display); letter-spacing: -.02em; }
.steps { margin: 44px 0 0; padding: 0; list-style: none; display: grid; gap: 30px; }
.step { display: grid; grid-template-columns: 76px 1fr; gap: 6px 26px; align-items: center; }
.num { display: grid; place-items: center; width: 76px; height: 76px; border-radius: 50%; background: var(--gold); color: var(--ink); font: 800 42px/1 var(--display); box-shadow: inset 0 -4px 0 rgba(0, 0, 0, .18); }
.q { font: 700 44px/1.15 var(--sans); }
.opts { grid-column: 2; display: flex; flex-wrap: wrap; gap: 14px; margin-top: 10px; }
.opts span { padding: 14px 26px; border-radius: 999px; background: rgba(255, 255, 255, .12); box-shadow: inset 0 0 0 2px rgba(255, 255, 255, .28); font: 700 30px/1 var(--sans); }
.dots { display: flex; gap: 14px; margin-top: 44px; }
.dots i { width: 22px; height: 22px; border-radius: 50%; background: rgba(255, 255, 255, .3); }
.dots i:first-child { width: 56px; border-radius: 999px; background: var(--gold); }
'''

WAVE = ('<svg viewBox="0 0 120 20" preserveAspectRatio="none" aria-hidden="true"><path d="M3 12 C 18 4, 30 17, 46 10 S 74 4, 90 11 S 110 13, 117 7" '
        'fill="none" stroke="#F5C33B" stroke-width="5" stroke-linecap="round"/></svg>')


def use(g):
    return f'<svg aria-hidden="true"><use href="#g-{g}"/></svg>'


def headline(text):
    *rest, last = text.split(' ')
    return f'<h1>{html.escape(" ".join(rest))} <em>{html.escape(last)}{WAVE}</em></h1>'


def shell(slug, body):
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8"><title>{slug}</title><style>{CSS}</style></head><body>'
            f'<svg width="0" height="0" style="position:absolute">{SYMBOLS}</svg><div class="pin">'
            f'<div class="brand"><span class="mark">{use("bow")}</span><span>Pressure <b>Gifts</b></span></div>{body}</div></body></html>')


def foot(label, cta_class=''):
    return f'<div class="foot"><span class="cta {cta_class}">{label}{use("arrow")}</span><span class="url">gifts.pressure.bar</span></div>'


# A label's glyph when the page's own per-card glyph would read as one item, not the category.
GLYPH = {'Food and drink': 'k-drink', 'Desk and office': 'k-tech', 'Cozy': 'k-home', 'Tech accessories': 'k-tech', 'STEM': 'k-science'}


def likes(page, groups):
    """The pin's groups (from the pool), each with the glyph its cards carry on the page; a group the page lacks stops the run."""
    by_label = {}
    for k, label in re.findall(r'<p class="eb (k-[a-z]+)">([^<]+)</p>', page):
        text = html.unescape(label)
        text = 'STEM' if text == 'stem' else text[0].upper() + text[1:]
        by_label.setdefault(text, Counter())[k] += 1
    missing = [g for g in groups if g not in by_label]
    if missing:
        sys.exit(f'groups not on the page: {missing}')
    return [(GLYPH.get(g, by_label[g].most_common(1)[0][0]), g) for g in groups]


def tile(pid, path, page):
    """eyebrow, big figure, tile line, tone, extra class for the big figure."""
    if m := re.fullmatch(r'/([a-z-]+)/under-(\d+)/', path):
        return 'Under', f'${m[2]}', html.unescape(re.search(r'<h1>([^<]+)</h1>', page)[1]), re.search(r'<span class="bpill tone-([a-z-]+)">', page)[1], ''
    if m := re.fullmatch(r'/toys/age-(\d+)/', path):
        a = int(m[1])
        return 'Age', 'Baby' if a == 0 else str(a), f'For {"babies" if a == 0 else f"{a} year olds"}, sorted by budget', TONES[a % 6], ''
    lane = path.strip('/').split('/')[0]
    if path.endswith('/best/'):
        return 'At every budget', 'Our top picks', 'Plus a short guide to choosing', 'gold', 'words'
    figures = re.findall(r'<span class="t-price">\$(\d+)</span>', page)
    return 'From under', f'${figures[0]}', f'to under ${figures[-1]}, {HUB_LINE[lane]}', 'tile-teal', ''


def finder():
    steps = [('Who is it for?', ['Secret Santa or a swap', 'A kid']),
             ('What is your budget?', ['Under $25', 'Under $50', 'Under $100']),
             ('What are they into?', ['Games', 'Coffee and tea', 'Not sure'])]
    step_html = ''.join(f'<li class="step"><span class="num">{i}</span><p class="q">{q}</p><p class="opts">{"".join(f"<span>{html.escape(o)}</span>" for o in opts)}</p></li>'
                        for i, (q, opts) in enumerate(steps, 1))
    return (headline('Not sure what to get?') +
            f'<div class="panel"><p class="eb">The gift finder</p><h2>Answer three questions,<br>get gift picks</h2>'
            f'<ol class="steps">{step_html}</ol><div class="dots"><i></i><i></i><i></i></div></div>' + foot('Start the finder'))


os.makedirs(f'{work}/pages', exist_ok=True)
for pin in POOL['pins']:
    pid = pin['id']
    if ids and pid not in ids or not ids and os.path.exists(f'{PNG}/{pid}.png'):
        continue
    path = re.match(r'https://[^/]+(/[^?]*)', pin['link'])[1]
    if path == '/finder/':
        open(f'{work}/pages/{pid}.html', 'w').write(shell(pid, finder()))
        print(f'{pid}\tfinder')
        continue
    page = open(f'{dist}{path}index.html').read()
    eb, big, line, tone, cls = tile(pid, path, page)
    like_html = ''.join(f'<div class="like"><div class="art {k}"><span class="disc">{use(k[2:])}</span></div><p>{html.escape(t)}</p></div>'
                        for k, t in likes(page, pin['groups']))
    body = (headline(HEADS[path.strip('/').split('/')[0]]) +
            f'<div class="tile tone-{tone}"><p class="t-eb">{html.escape(eb)}</p><p class="t-big {cls}">{html.escape(big)}</p>'
            f'<p class="t-line">{html.escape(line)}</p><svg class="t-bow" aria-hidden="true"><use href="#g-bow"/></svg></div>'
            f'<div class="likes">{like_html}</div>' + foot('See the picks', 'teal' if tone == 'cranberry' else ''))
    open(f'{work}/pages/{pid}.html', 'w').write(shell(pid, body))
    print(f'{pid}\ttone={tone}\tbig={big}\tline={line}\tlikes={"; ".join(pin["groups"])}')
