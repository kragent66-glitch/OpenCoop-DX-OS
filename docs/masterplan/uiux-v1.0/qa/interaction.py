from playwright.sync_api import sync_playwright
from pathlib import Path
import json
root=Path(__file__).resolve().parents[1]
html=(root/'prototype/index.html').read_text(); results=[]; errors=[]
def check(name,fn):
 try:fn();results.append((name,'PASS'));print('PASS',name,flush=True)
 except Exception as e:results.append((name,'FAIL: '+str(e)[:300]));print('FAIL',name,str(e)[:300],flush=True)
def assert_(x):
 assert x
with sync_playwright() as p:
 b=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
 pg=b.new_page(viewport={'width':1440,'height':900},device_scale_factor=1);pg.on('pageerror',lambda e:errors.append(str(e)));pg.set_content(html,wait_until='load');pg.set_default_timeout(3000)
 front=lambda:pg.locator('.window.front')
 def action(a,v=None,modal=False):
  sel=f'[data-action="{a}"]'+(f'[data-val="{v}"]' if v is not None else '')
  (pg.locator('#overlay') if modal else front()).locator(sel).first.click()
 def open_(id):pg.evaluate('id=>openScreen(id)',id);assert_(front().get_attribute('data-screen')==id)
 def txt():return front().inner_text()
 def fill(name,value):pg.locator(f'#overlay [name="{name}"]').fill(value)
 def submit():pg.locator('#overlay form button[type=submit]').click()
 def role(r):pg.locator('#role-select').select_option(r)
 def modal_text():return pg.locator('#overlay').inner_text()
 def capture(name):
  pg.locator('#toast').evaluate('e=>e.hidden=true')
  pg.screenshot(path=str(root/'previews'/name))
 def mini():
  open_('mini');assert_('Chưa có kết quả' in txt());action('mini-choice','0:20');action('mini-choice','1:10');assert_('2/3' in txt());action('mini-choice','2:10');assert_('H 60%' in txt() and 'Mức 2' in txt());capture('03-mini-hpdi.png');action('save-mini');assert_('MINI · Phiên demo mới' in txt())
 check('Mini: incomplete and H60/P20/D10/I10, level 2; save distinct history',mini)
 def full():
  open_('full');assert_(front().get_by_role('button',name='Công bố HPDI').is_disabled());open_('evidence');action('add-evidence');open_('full');assert_(front().get_by_role('button',name='Công bố HPDI').is_disabled());capture('04-full-evidence-gated.png')
 check('FULL blocks publication even after one sample evidence',full)
 def notes():
  open_('notes');action('new-note');fill('title','Ghi chú kiểm thử');fill('body','Chứng cứ mẫu');submit();assert_('Ghi chú kiểm thử' in txt());n=pg.evaluate('state.notes.at(-1).id');action('convert-note',n);fill('due','07/12/2026');fill('criteria','Có biên bản');submit();assert_('Ghi chú kiểm thử' in txt());capture('06-my-work.png');t=pg.evaluate('state.taskList.at(-1).id');front().locator(f'[data-detail="task:{t}"]').click();action('start-task',t,True);front().locator(f'[data-detail="task:{t}"]').click();action('finish-task',t,True);fill('proof','Biên bản DEMO');submit();assert_(pg.evaluate('state.taskList.at(-1).status')=='Hoàn thành')
 check('Note -> task -> start -> complete with proof',notes)
 def cal():
  open_('calendar');action('schedule-task');pg.locator('#overlay [name=time]').select_option('09:00');submit();assert_(pg.locator('#overlay').is_visible());assert_('Khung giờ đã có cam kết' in pg.locator('#toast').inner_text());pg.locator('#overlay [name=time]').select_option('10:00');submit();assert_(pg.evaluate('state.calendarBlocks.length')==1);capture('07-calendar.png')
 check('Time block rejects overlap then saves free slot',cal)
 def tickets():
  open_('tickets');action('ticket','TCK-014');action('assign-ticket');assert_('Đang xử lý' in txt());action('ticket-to-task');assert_('Kiểm tra chênh lệch' in txt());open_('ticket');action('close-ticket');fill('proof','Biên bản DEMO 14');pg.locator('#overlay [name=confirmed]').check();submit();assert_('Đóng' in txt());action('csat-ticket');submit();assert_('5/5' in txt());capture('09-ticket-detail.png')
 check('Ticket assign -> linked task -> proof required close -> CSAT',tickets)
 def ai():
  open_('ai');front().locator('[data-detail="AI-083"]').click();assert_(pg.locator('#overlay').get_by_role('button',name='Không đủ điều kiện phê duyệt').is_disabled());action('close-modal',modal=True);front().locator('.action-row[data-detail="AI-082"]').click();action('decide-ai','accept:AI-082',True);assert_(pg.locator('#overlay').is_visible());pg.locator('#approval-reason').fill('Kiểm tra chênh lệch; chưa chi tiền');capture('12-ai-hitl.png');action('decide-ai','accept:AI-082',True);assert_(pg.evaluate('state.aiDecisions["AI-082"]')=='Chấp thuận DEMO');open_('trace');assert_('Chưa thực thi' in txt());open_('ai');action('toggle-ai');assert_('Đã bật phanh' in txt());capture('11-ai-center.png')
 check('AI: stale denied, reason required, decision not execution, emergency stop',ai)
 def retry():
  open_('run');action('retry-run');action('confirm-retry',modal=True);assert_(pg.locator('#overlay').is_visible());pg.locator('#retry-check').check();action('confirm-retry',modal=True);assert_('RC-DEMO-402' in txt());capture('10-workflow-run.png')
 check('Retry requires receipt check then demo receipt',retry)
 def dq():
  open_('quality');action('resolve-dq');fill('proof','Tái kiểm tra DEMO');pg.locator('#overlay [name=confirmed]').check();submit();assert_('Đã rà soát DEMO' in txt())
 check('Data issue requires evidence and confirmation',dq)
 def weigh():
  role('accountant');capture('15-accountant.png');open_('weigh');front().locator('#weigh-parcel').select_option('blocked');front().locator('#weigh-form button[type=submit]').click();assert_('Bị chặn DEMO' in txt());assert_('RC-DEMO-W01' not in txt());capture('16-weigh-blocked.png');front().locator('#weigh-parcel').select_option('ok');front().locator('#weigh-form button[type=submit]').click();assert_('RC-DEMO-W01' in txt());open_('settle');assert_(front().get_by_role('button',name='Chốt kỳ / ghi nhận chi trả').is_disabled())
 check('PHI hard-block demo and valid fixture; settlement cannot close',weigh)
 def neutral():
  role('manager');pg.locator('#tenant-select').select_option('neutral');assert_(front().get_attribute('data-screen')=='neutral');assert_(not pg.evaluate("canGo('tea')"));assert_('Không bật plugin chuyên ngành' in txt());capture('02-core-zero-plugin.png');open_('work');assert_('phiếu cân' not in txt().lower());open_('knowledge');assert_('SOP tiếp nhận yêu cầu' in txt());open_('hpdi');assert_('Chưa có' in txt());open_('vitality');assert_('Chưa đo sức sống' in txt());pg.locator('#tenant-select').select_option('tea');assert_(front().get_attribute('data-screen')=='manager')
 check('0-plugin: no tea routes or tea operational fixture on core views',neutral)
 def chrome():
  pg.keyboard.press('Control+k');assert_(pg.locator('#launcher-search').is_visible());pg.locator('#launcher-search').fill('HPDI');assert_(pg.locator('#launcher-grid [data-search]:visible').count()>=1);pg.keyboard.press('Escape');assert_(not pg.locator('#overlay').is_visible());pg.locator('#systembar [data-action=control]').click();action('palette','emerald',True);action('theme','dark',True);assert_(pg.evaluate("document.documentElement.dataset.theme==='dark'"));action('close-modal',modal=True);capture('17-manager-emerald-dark.png');pg.locator('#systembar [data-action=lock]').click();assert_(pg.locator('#lock').is_visible());capture('18-lock-screen.png');pg.locator('#unlock').click();assert_(not pg.locator('#lock').is_visible());pg.locator('#systembar [data-action=control]').click();action('theme','light',True);action('close-modal',modal=True);capture('19-manager-emerald-light.png');pg.locator('#systembar [data-action=control]').click();action('palette','graphite',True);action('theme','dark',True);action('close-modal',modal=True);capture('20-manager-graphite-dark.png');pg.locator('#systembar [data-action=control]').click();action('theme','light',True);action('close-modal',modal=True)
 check('Spotlight, theme/palette, lock/unlock',chrome)
 def windows():
  open_('work');orig=front().bounding_box();front().locator('[data-win=max]').click();assert_(front().bounding_box()['width']>=orig['width']);front().locator('[data-win=max]').click();front().locator('[data-win=min]').click();assert_(pg.locator('[data-screen=work]').is_hidden());pg.locator('#dock [data-go=work]').click();assert_(front().get_attribute('data-screen')=='work');bar=front().locator('.windowbar').bounding_box();pg.mouse.move(bar['x']+bar['width']/2,bar['y']+22);pg.mouse.down();pg.mouse.move(bar['x']+bar['width']/2+25,bar['y']+42);pg.mouse.up();assert_(abs(front().bounding_box()['x']-orig['x'])>=10);front().locator('[data-win=close]').click();assert_(pg.locator('[data-screen=work]').count()==0)
 check('Window maximize, restore, minimize, reopen, drag, close',windows)
 # Additional first-viewport representative images after clean fixture
 pg.evaluate("state=structuredClone(initialTea);clearWindows();renderSystem();openScreen('manager')")
 for name,id in [('05-vitality.png','vitality'),('08-para.png','knowledge'),('13-metric-registry.png','metrics'),('14-dx-journey.png','journey'),('21-dx-lab.png','sandbox'),('22-ui-states.png','states'),('23-store.png','store'),('24-gallery.png','gallery')]:open_(id);capture(name)
 role('officer');capture('25-officer.png');role('staff');capture('26-staff.png');role('admin');capture('27-admin.png');role('manager');open_('manager')
 pg.set_viewport_size({'width':390,'height':844})
 def mobile():
  role('farmer');capture('28-farmer-mobile.png');assert_(front().evaluate('e=>e.scrollWidth<=e.clientWidth+1'));open_('journal');front().locator('#journal-text').fill('Quan sát lá DEMO');front().locator('#journal-network').select_option('offline');front().locator('#journal-form button[type=submit]').click();assert_('chờ đồng bộ' in txt());capture('29-journal-offline-mobile.png');action('sync-journal');assert_('receipt NK-DEMO-01' in txt());open_('money');capture('30-money-mobile.png');front().locator('[data-detail=cash]').first.click();assert_('48.600.000' not in modal_text());action('close-modal',modal=True)
 check('Mobile farmer 390x844: pending sync, demo receipt, own record scope',mobile)
 def all_mobile():
  count=0
  for r in ['manager','accountant','officer','farmer','staff','admin']:
   pg.evaluate('r=>switchRole(r)',r)
   for id in pg.evaluate('accessible()'):
    open_(id);count+=1
    assert_(front().locator('.windowcontent').evaluate('e=>e.scrollWidth<=e.clientWidth+2'))
  print('Mobile role/screen renders:',count,flush=True)
 check('Mobile role/screen rendering, no horizontal main content overflow',all_mobile)
 role('manager');capture('31-manager-mobile.png');
 print('Screen IDs:',pg.evaluate('Object.keys(screens).length'),'page errors:',errors,flush=True)
 b.close()
 report={'results':[{'test':n,'result':v} for n,v in results],'browser_errors':errors,'method':'Chromium Playwright page.set_content(local self-contained HTML); local file/localhost navigation blocked by environment, no server/production test.'}
 (root/'qa/results.json').write_text(json.dumps(report,ensure_ascii=False,indent=2));
 print('TOTAL',sum(v=='PASS' for _,v in results),'/',len(results))
