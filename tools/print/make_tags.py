"""Hang tags for Club Clocks: 12 per letter sheet (2 x 3.5 in), fronts then backs for each size.
Print double-sided, flip on the long edge, on card stock; cut on the marks and punch the circle."""
import re, segno, sys, os
from playwright.sync_api import sync_playwright
REPO = sys.argv[1] if len(sys.argv) > 1 else '/home/claude/repo'
OUT = sys.argv[2] if len(sys.argv) > 2 else 'Club-Clocks-hang-tags.pdf'
SIZES = [("516", "Large", "516 mm (20.3 in)", "188 mm (7.4 in)", "103 mm (4.1 in)"),
         ("440", "Medium", "440 mm (17.3 in)", "169 mm (6.6 in)", "93 mm (3.6 in)"),
         ("363", "Small", "363 mm (14.3 in)", "152 mm (6.0 in)", "83 mm (3.3 in)")]
svg_in = lambda p: re.sub(r'<\?xml[^>]*\?>', '', open(os.path.join(REPO, p)).read())
LOGO = svg_in('logo-light.svg')
q = segno.make('https://clubclocks.netlify.app/assembly', error='q')
q.save('/tmp/tagqr.svg', scale=10, border=1, dark='#1E4A3A', light=None, xmldecl=False, svgns=True)
QR = open('/tmp/tagqr.svg').read(); m = re.search(r'width="(\d+)" height="(\d+)"', QR)
QR = QR.replace(m.group(0), f'viewBox="0 0 {m.group(1)} {m.group(2)}"')

def front(s):
    k, name, tall, housing, dial = s
    return f'''<div class="tag f"><i class="hole"></i>
      <div class="logo">{LOGO}</div><div class="rule"></div>
      <div class="what">Custom golf<br>post clock</div>
      <div class="size">{name.upper()} · {tall}</div>
      <div class="made">Made to order for your club</div></div>'''

def back(s):
    k, name, tall, housing, dial = s
    return f'''<div class="tag b"><i class="hole"></i>
      <div class="bt">{name} post clock</div>
      <ul><li>{tall} tall</li><li>Housing {housing}</li><li>Dial {dial}</li>
          <li>Twist-locks together, no glue or tools</li><li>Quartz movement, battery included</li></ul>
      <div class="qr">{QR}<span>Scan for the<br>3D assembly guide</span></div>
      <div class="price">Price <b></b></div>
      <div class="by">Club Clocks by Afternoon Golf Club</div></div>'''

pages = []
for s in SIZES:
    pages.append('<section class="page">' + ''.join(front(s) for _ in range(12)) + '<div class="marks"></div></section>')
    pages.append('<section class="page">' + ''.join(back(s) for _ in range(12)) + '</section>')

html = '''<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Source+Serif+4:opsz,wght@8..60,600;8..60,700&display=swap">
<style>
@page{size:8.5in 11in;margin:0}
*{box-sizing:border-box}html,body{margin:0}
body{font-family:Inter,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.page{width:8.5in;height:11in;position:relative;display:grid;grid-template-columns:repeat(4,2in);grid-template-rows:repeat(3,3.5in);
  padding:.25in;justify-content:center;align-content:center;break-after:page;overflow:hidden}
.tag{position:relative;width:2in;height:3.5in;display:flex;flex-direction:column;align-items:center;text-align:center;overflow:hidden}
.hole{position:absolute;top:.2in;left:50%;width:.2in;height:.2in;margin-left:-.1in;border-radius:50%}
.f{background:#1E4A3A;color:#F5F0E3;padding:.6in .16in .2in;outline:.5pt solid rgba(255,255,255,.28);outline-offset:-.25pt}
.f::before{content:"";position:absolute;inset:.09in;border:.75pt solid #C2A458;border-radius:6pt}
.f .hole{background:#F5F0E3;box-shadow:0 0 0 1.5pt #C2A458}
.f .logo{margin-top:auto}.f .logo svg{width:1.6in;height:auto;display:block}
.f .rule{width:.5in;height:1.2pt;background:#C2A458;margin:.2in 0 .18in}
.f .what{font:700 17pt/1.08 Caladea,"Source Serif 4",serif;letter-spacing:.005em}
.f .size{margin-top:.16in;font-size:7pt;font-weight:600;letter-spacing:.09em;color:#C2A458}
.f .made{margin-top:auto;font-size:7.5pt;color:#CFDCD4;font-style:italic}
.b{background:#fff;color:#1C2620;padding:.5in .2in .18in;align-items:stretch;text-align:left;outline:.5pt dashed #C9CFCB;outline-offset:-.25pt}
.b .hole{border:1pt solid #9AA39D}
.b .bt{font:700 11.5pt/1.15 Caladea,"Source Serif 4",serif;color:#1E4A3A;text-align:center;margin-bottom:.08in}
.b ul{margin:0;padding:0;list-style:none;font-size:7.4pt;line-height:1.4;color:#34413A}
.b li{padding-left:.11in;position:relative}.b li::before{content:"";position:absolute;left:0;top:.6em;width:3.5pt;height:3.5pt;border-radius:50%;background:#C2A458}
.b .qr{display:flex;align-items:center;gap:.08in;margin:.12in 0 .1in}
.b .qr svg{width:.78in;height:.78in;flex:none;display:block}
.b .qr span{font-size:7pt;font-weight:600;color:#1E4A3A;line-height:1.3}
.b .price{margin-top:auto;display:flex;align-items:flex-end;gap:5pt;font:700 10pt Inter,sans-serif;color:#1E4A3A}
.b .price b{flex:1;border-bottom:.9pt solid #1C2620;height:15pt}
.b .by{margin-top:.07in;font-size:6.3pt;color:#66716A;text-align:center;letter-spacing:.02em}
</style></head><body>''' + ''.join(pages) + '</body></html>'
open('/tmp/tags.html', 'w').write(html)
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(); pg.goto('file:///tmp/tags.html'); pg.wait_for_timeout(1500)
    pg.pdf(path=OUT, width='8.5in', height='11in', print_background=True)
print('wrote', OUT)
