"""Assembly QR card: two 8.5 x 5.5 in cards per letter sheet. Rebuilds the QR code and address in
assembly_qr_card.html, then prints it to PDF."""
import re, segno, sys, os
from playwright.sync_api import sync_playwright
URL = 'https://clocks.afternoongolfclub.com/assembly'
here = os.path.dirname(os.path.abspath(__file__))
OUT = sys.argv[1] if len(sys.argv) > 1 else 'Club-Clocks-assembly-QR-card.pdf'
src = os.path.join(here, 'assembly_qr_card.html')
q = segno.make(URL, error='q')
q.save('/tmp/cardqr.svg', scale=10, border=2, dark='#1E4A3A', light=None, xmldecl=False, svgns=True)
svg = open('/tmp/cardqr.svg').read(); m = re.search(r'width="(\d+)" height="(\d+)"', svg)
svg = svg.replace(m.group(0), f'viewBox="0 0 {m.group(1)} {m.group(2)}"')
html = open(src).read()
html = re.sub(r'<svg xmlns="http://www.w3.org/2000/svg"[^>]*class="segno".*?</svg>', lambda _: svg, html, flags=re.S)
html = re.sub(r'(<span>Or visit</span> )[^<]+', r'\g<1>' + URL.replace('https://', ''), html)
open(src, 'w').write(html)
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(); pg.goto('file://' + src); pg.wait_for_timeout(800)
    pg.pdf(path=OUT, width='8.5in', height='11in', print_background=True)
print('wrote', OUT)
