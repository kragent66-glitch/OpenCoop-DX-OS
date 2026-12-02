from playwright.sync_api import sync_playwright
from pathlib import Path
import json, sys
root=Path(__file__).resolve().parents[1]
with sync_playwright() as p:
 browser=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
 page=browser.new_page(viewport={'width':1440,'height':900},device_scale_factor=1)
 errors=[]
 page.on('pageerror',lambda e:errors.append(str(e)))
 page.set_content((root/'prototype/index.html').read_text(),wait_until='load')
 print('title',page.title(), 'errors',errors)
 print('window',page.locator('.window.front').count())
 page.screenshot(path=str(root/'previews/01-manager-graphite.png'))
 print('front',page.locator('.window.front h1').all_text_contents())
 for r in ['manager','accountant','officer','farmer','staff','admin']:
  page.evaluate('r=>switchRole(r)',r)
  ids=page.evaluate('accessible()')
  for id in ids:
   try:
    page.evaluate('id=>openScreen(id)',id)
    front=page.locator('.window.front')
    assert front.count()==1 and front.get_attribute('data-screen')==id
    assert front.locator('.page').inner_text().strip()
   except Exception as e:print('ERR',r,id,str(e)[:300]);raise
  print(r,len(ids),'screens OK')
 page.evaluate("switchRole('manager');switchTenant('neutral')")
 for id in page.evaluate('accessible()'):
  page.evaluate('id=>openScreen(id)',id)
 print('neutral screens',len(page.evaluate('accessible()')))
 print('page errors',errors)
 browser.close()
