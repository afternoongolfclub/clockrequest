"""Assembly QR card: four 4.25 x 5.5 in cards per letter sheet (two across, two down), with cut marks.
Print at 100% on card stock and cut on the lines."""
import re, segno, sys, os
from playwright.sync_api import sync_playwright
URL = 'https://clocks.afternoongolfclub.com/assembly'
REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = sys.argv[1] if len(sys.argv) > 1 else 'Club-Clocks-assembly-QR-card.pdf'

q = segno.make(URL, error='q')
q.save('/tmp/cardqr.svg', scale=10, border=2, dark='#1E4A3A', light=None, xmldecl=False, svgns=True)
QR = open('/tmp/cardqr.svg').read(); m = re.search(r'width="(\d+)" height="(\d+)"', QR)
QR = QR.replace(m.group(0), f'viewBox="0 0 {m.group(1)} {m.group(2)}"')
LOGO = re.sub(r'<\?xml[^>]*\?>', '', open(os.path.join(REPO, 'logo-light.svg')).read())

card = f'''<section class="card">
  <div class="head">{LOGO}</div>
  <div class="inner">
    <h1>Putting your clock together</h1>
    <p class="lede">It twist-locks together: no glue, no tools.</p>
    <div class="qrbox">{QR}</div>
    <div class="scan">Scan with your phone camera</div>
    <p class="how">A step-by-step 3D guide builds the clock from the base up, then shows how to change the battery.</p>
    <div class="url"><span>Or visit</span> {URL.replace('https://', '')}</div>
    <div class="contact">Questions? afternoongolfclub@gmail.com</div>
  </div>
</section>'''

html = f'''<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{{font-family:Caladea;src:url(file:///usr/share/fonts/truetype/crosextra/Caladea-Bold.ttf);font-weight:700}}
@page{{size:8.5in 11in;margin:0}}
*{{box-sizing:border-box}}html,body{{margin:0}}
body{{font-family:Inter,sans-serif;color:#1C2620;-webkit-print-color-adjust:exact;print-color-adjust:exact}}
.sheet{{width:8.5in;height:11in;display:grid;grid-template-columns:4.25in 4.25in;grid-template-rows:5.5in 5.5in;position:relative}}
.card{{position:relative;overflow:hidden;display:flex;flex-direction:column}}
.card::after{{content:"";position:absolute;inset:.16in;border:1pt solid #C2A458;border-radius:8pt;pointer-events:none}}
.head{{background:#1E4A3A;margin:.16in .16in 0;border-radius:8pt 8pt 0 0;padding:.14in .2in;display:flex;justify-content:center}}
.head svg{{height:.46in;width:auto;display:block}}
.inner{{flex:1;padding:.12in .38in .3in;display:flex;flex-direction:column;align-items:center;text-align:center}}
h1{{font:700 17pt/1.05 Caladea,serif;color:#1E4A3A;margin:.04in 0 .05in}}
.lede{{font-size:9.5pt;font-weight:600;color:#1E4A3A;margin:0 0 .1in;line-height:1.3}}
.qrbox{{width:1.85in;height:1.85in;border:1.2pt solid #1E4A3A;border-radius:8pt;padding:.07in;background:#fff}}
.qrbox svg{{width:100%;height:100%;display:block}}
.scan{{margin-top:.05in;font-size:8.5pt;font-weight:600;color:#1E4A3A}}
.how{{font-size:8.5pt;line-height:1.35;color:#34413A;margin:.09in 0 0}}
.url{{margin-top:auto;font-size:8.5pt;font-weight:600;color:#1E4A3A}}
.url span{{font-weight:400;color:#5D6A62}}
.contact{{margin-top:.02in;font-size:8pt;color:#5D6A62}}
/* cut lines through the middle, both ways */
.cutv{{position:absolute;left:4.25in;top:0;bottom:0;border-left:.5pt dashed #A9B0AB}}
.cuth{{position:absolute;top:5.5in;left:0;right:0;border-top:.5pt dashed #A9B0AB}}
</style></head><body><div class="sheet">{card*4}<i class="cutv"></i><i class="cuth"></i></div></body></html>'''

open('/tmp/assembly_card_4up.html', 'w').write(html)
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(); pg.goto('file:///tmp/assembly_card_4up.html'); pg.wait_for_timeout(800)
    pg.pdf(path=OUT, width='8.5in', height='11in', print_background=True)
print('wrote', OUT)
