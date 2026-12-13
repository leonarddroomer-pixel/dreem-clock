# Browser test of dreem Clock against the in-memory Firebase stand-in (no real data touched).
import json, subprocess, time, sys
from playwright.sync_api import sync_playwright
srv = subprocess.Popen([sys.executable, "-m", "http.server", "8765"], cwd="/home/claude/dreem-clock", stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
O = "orgs/dreem/"
seed = {
  O+"staff/u1": {"name": "Pieter Supervisor", "staffId": "pieter", "role": "staff", "clock": "supervisor", "clockAdd": True, "active": True},
  O+"staff/u2": {"name": "Leonard", "role": "owner", "active": True},
  O+"staff/u3": {"name": "Brian", "staffId": "brian", "role": "staff", "active": True}, O+"companies/dreemfruit": {"name": "dreemFRUIT"},
  O+"loginNames/pieter": {"name": "Pieter Supervisor"}, O+"loginNames/leonard": {"name": "Leonard"}, O+"loginNames/brian": {"name": "Brian"},
  O+"planFarms/df": {"name": "dreemFRUIT"},
  O+"planTeams/df_t1": {"farmId": "df", "id": "t1", "name": "Team 1", "active": True, "order": 1},
  O+"planTeams/df_t2": {"farmId": "df", "id": "t2", "name": "Team 2", "active": True, "order": 2},
  O+"planBlocks/df_C6": {"farmId": "df", "code": "C6", "cultivar": "Forelle", "shape": "[[-33.5404784,19.2310771],[-33.5401386,19.2303582],[-33.5392265,19.2308679],[-33.5395797,19.2316457]]"}, O+"planBlocks/df_D2": {"farmId": "df", "code": "D2", "cultivar": "Packham", "shape": "[[-33.5328243,19.2299184],[-33.5321893,19.2305996],[-33.5329808,19.2313775],[-33.5336023,19.2307338]]"},
  O+"jobTypes/prune": {"code": "110", "label": "Pruning", "group": "Winter"}, O+"jobTypes/thin": {"code": "120", "label": "Thinning", "group": "Summer"},
  O+"workers/w1": {"name": "Sipho Dlamini", "no": "101", "teamId": "df_t1", "farmId": "df", "active": True, "cardId": "c1"},
  O+"workers/w2": {"name": "Thandi Mokoena", "no": "102", "teamId": "df_t1", "farmId": "df", "active": True, "cardId": "c2"},
  O+"workers/w3": {"name": "Johan Adams", "no": "103", "teamId": "df_t1", "farmId": "df", "active": True, "cardId": "c3"},
  O+"clockCards/c1": {"workerId": "w1", "active": True}, O+"clockCards/c2": {"workerId": "w2", "active": True}, O+"clockCards/c3": {"workerId": "w3", "active": True},
  O+"clockRates/r1": {"unit": "bin", "rate": 30, "from": "2026-01-01", "active": True},
  O+"clockTags/aa01": {"farmId": "df", "block": "C6"}, O+"clockTags/aa02": {"farmId": "df", "block": "D2"},
}
users = {"pieter@staff.dreem-chat.app": {"uid": "u1", "pin": "123456"}, "leonard@staff.dreem-chat.app": {"uid": "u2", "pin": "654321"}, "brian@staff.dreem-chat.app": {"uid": "u3", "pin": "111111"}}
init = "window.__fakeDB = JSON.parse(sessionStorage.getItem('db') || %s); window.__fakeUsers = %s; window.__shift = 0; Object.defineProperty(navigator, 'geolocation', { value: { watchPosition: ok => { const f = () => ok({ coords: { latitude: -33.5398, longitude: 19.2310, accuracy: 8 } }); setTimeout(f, 0); setInterval(f, 300); return 1; }, clearWatch: () => {} } }); const __n = Date.now.bind(Date); Date.now = () => __n() + window.__shift; addEventListener('beforeunload', () => sessionStorage.setItem('db', JSON.stringify(window.__fakeDB)));" % (json.dumps(json.dumps(seed)), json.dumps(users))
errors = []
def shot(p, name): p.screenshot(path=f"/home/claude/dreem-clock/test/shots/{name}.png")
with sync_playwright() as pw:
    b = pw.chromium.launch(args=["--no-proxy-server"])
    ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, service_workers="block")
    ctx.add_init_script(init)
    for m in ["app", "auth", "firestore", "storage"]:
        ctx.route(f"https://www.gstatic.com/firebasejs/11.0.2/firebase-{m}.js", lambda r, req=None, m=m: r.fulfill(path=f"/home/claude/dreem-clock/test/fake/firebase-{m}.js", content_type="text/javascript"))
    p = ctx.new_page(); p.on("dialog", lambda d: d.accept()); p.on("pageerror", lambda e: errors.append(str(e))); p.on("console", lambda m: m.type == "error" and errors.append(m.text))
    p.on("requestfailed", lambda r: print("FAIL", r.url, r.failure)); p.goto("http://localhost:8765/index.html?emu=1", wait_until="commit"); p.wait_for_selector("#who option[value=pieter]", state="attached")
    shot(p, "01-signin")
    p.select_option("#who", "pieter"); p.fill("#pin", "123456"); p.click("#go")
    # No team to pick: straight to the supervisor's own crew
    p.wait_for_selector("#scan"); shot(p, "03-crew-empty")
    assert "Yard scan" in p.inner_text("main")
    # Workers tab: set someone up before clocking, card tapped now
    p.click("[data-tab=people]"); p.wait_for_selector("#w-new"); p.click("#w-new"); p.wait_for_selector("#f-name")
    p.fill("#f-id", "8001015009087"); p.fill("#f-name", "Nomsa Khumalo"); p.fill("#f-no", "104")
    p.evaluate("window.__nextCard = 'ec99'"); p.click("#f-card"); p.wait_for_timeout(200); shot(p, "02-new-worker")
    assert "Card ready" in p.inner_text(".sheet")
    p.click("#f-next"); p.wait_for_timeout(300)
    p.fill("#f-name", "Piet Later")
    # v8.1: an ID photo needs the worker's consent tick before it saves
    p.set_input_files("#f-ph", "/home/claude/dreem-clock/test/id_book.png"); p.wait_for_selector("#f-cons"); p.click("#f-ok"); p.wait_for_timeout(200)
    assert p.query_selector("#f-name"), "saved without consent"
    p.check("#f-cons"); p.click("#f-ok"); p.wait_for_timeout(400)
    assert p.evaluate("Object.values(window.__fakeDB).some(v => v.idPhoto && v.consent === true)")
    # ID barcode: a photo of the smart ID card's barcode fills in the name and ID number (ZXing in headless Chromium)
    p.click("#w-new"); p.wait_for_selector("#f-bc", state="attached")
    p.set_input_files("#f-bc", "/home/claude/dreem-clock/test/id_smart.jpg"); p.wait_for_function("document.querySelector('#f-bcmsg') && !document.querySelector('#f-bcmsg').textContent.includes('Reading')", timeout=30000); p.wait_for_timeout(200); shot(p, "02c-id-barcode")
    assert p.input_value("#f-name") == "Thandiwe Nomvula Zulu" and p.input_value("#f-id") == open("/home/claude/dreem-clock/test/id_smart_id.txt").read(), (p.input_value("#f-name"), p.input_value("#f-id"), p.inner_text(".sheet"))
    assert "Born 1990-01-01" in p.inner_text(".sheet")
    p.set_input_files("#f-bc", "/home/claude/dreem-clock/test/id_book.png"); p.wait_for_function("document.querySelector('#f-bcmsg').textContent.includes('ID book') || document.querySelector('#f-bcmsg').textContent.includes('Couldn')", timeout=30000)
    assert p.input_value("#f-id") == "8001015009087" and "ID book" in p.inner_text(".sheet"), p.inner_text(".sheet")
    p.click("#f-x"); p.wait_for_timeout(200)
    nomsa = p.evaluate("Object.entries(window.__fakeDB).find(([k,v]) => k.includes('/workers/') && v.name === 'Nomsa Khumalo')")
    assert nomsa and nomsa[1]["dob"] == "1980-01-01" and nomsa[1]["cardId"] == "ec99", nomsa
    p.click("[data-pf=nocard]"); p.wait_for_timeout(100); shot(p, "02b-workers")
    assert "Piet Later" in p.inner_text("main") and "Nomsa" not in p.inner_text("main")
    piet = p.evaluate("Object.entries(window.__fakeDB).find(([k,v]) => k.includes('/workers/') && v.name === 'Piet Later')[0].split('/').pop()")
    p.click(f"[data-ew={piet}]"); p.wait_for_selector("#cs-tap"); p.evaluate("window.__nextCard = 'ab12'"); p.click("#cs-tap"); p.wait_for_timeout(300)
    assert p.evaluate(f"window.__fakeDB['orgs/dreem/workers/{piet}'].cardId") == "ab12"
    p.click("[data-tab=team]"); p.wait_for_selector("#scan")
    kinds = lambda: p.evaluate("Object.entries(window.__fakeDB).filter(([k]) => k.includes('/clockEvents/')).map(([k,v]) => v.kind + ':' + (v.workerId||v.block||''))")
    # YARD: anyone, any phone. Sipho, Thandi, Johan clock in; a double tap counts once.
    assert "Yard scan" in p.inner_text("main")
    for c in ["c1", "c2", "c3", "c1"]: p.evaluate(f"window.__tag('{c}')"); p.wait_for_timeout(150)
    shot(p, "03b-yard")
    assert kinds().count("att:w1") == 1 and "not on a crew yet 3" in p.inner_text("main").lower(), (kinds(), p.inner_text("main"))
    # BLOCK: cards tapped before the block and activity are set are held, then put on the crew once it is saved.
    p.evaluate("window.__shift = 12*60000"); p.click("[data-mode=block]")
    p.evaluate("window.__tag('c1')"); p.wait_for_selector("#p-ok"); p.evaluate("window.__tag('c2')"); p.wait_for_timeout(200)
    assert "Waiting to go on your crew: Sipho Dlamini, Thandi Mokoena" in p.inner_text(".sheet"), p.inner_text(".sheet")
    p.select_option("#p-block", "C6"); p.click("button.row[data-act=prune]"); shot(p, "04-block-sheet"); p.click("#p-ok"); p.wait_for_timeout(300)
    p.evaluate("window.__tag('ec99')"); p.wait_for_timeout(200)   # Nomsa: no yard scan, the block scan clocks her in
    assert "no yard scan" in p.inner_text("#toast"), p.inner_text("#toast")
    p.evaluate("window.__tag('c1')"); p.wait_for_timeout(300); shot(p, "05-team-in")
    assert "in my crew now 3" in p.inner_text("main").lower(), p.inner_text("main")
    assert not any(k.startswith("out:") for k in kinds())
    p.click("[data-mode=count]"); p.click("[data-unit=bin]")
    for _ in range(2): p.evaluate("window.__tag('c1')"); p.wait_for_timeout(150)
    p.wait_for_timeout(200); shot(p, "05b-count")
    assert "2 bins" in p.inner_text("main"), p.inner_text("main")
    p.click("[data-mode=block]")
    p.click("#travel"); p.wait_for_timeout(200); shot(p, "08-travel")
    p.evaluate("window.__tag('aa02')"); p.wait_for_selector("#p-ok"); p.click("button.row[data-act=thin]"); p.click("#p-ok"); p.wait_for_timeout(200)
    # LUNCH: Sipho scans out and back in at the yard, then the block scan; the expected list shows him until then.
    p.evaluate("window.__shift = 4*3600000"); p.click("[data-mode=yard]"); p.evaluate("window.__tag('c1')"); p.wait_for_timeout(200)
    assert "OUT" in p.inner_text("#toast"), p.inner_text("#toast")
    p.evaluate("window.__shift = 4*3600000 + 45*60000"); p.evaluate("window.__tag('c1')"); p.wait_for_timeout(200)
    assert "IN" in p.inner_text("#toast")
    p.click("[data-mode=block]"); p.wait_for_timeout(200); shot(p, "08b-expected")
    m = p.inner_text("main")
    assert "expected" in m.lower() and "Sipho Dlamini" in m and "not on any crew for over 30 min: Johan Adams" in m, m
    p.evaluate("window.__tag('c1')"); p.wait_for_timeout(200)
    assert "in my crew now 3" in p.inner_text("main").lower()
    p.click("#menu"); p.click("#m-out"); p.wait_for_selector("#who option[value=leonard]", state="attached")
    p.select_option("#who", "leonard"); p.fill("#pin", "654321"); p.click("#go"); p.wait_for_selector("#scan")
    p.evaluate("window.__tag('aa01')"); p.wait_for_selector("#p-ok"); p.click("button.row[data-act=prune]"); p.click("#p-ok")
    p.evaluate("window.__tag('c2')"); p.wait_for_timeout(300)
    assert "in my crew now 1" in p.inner_text("main").lower(), p.inner_text("main")
    p.click("#menu"); p.click("#m-out"); p.wait_for_selector("#who option[value=pieter]", state="attached")
    p.select_option("#who", "pieter"); p.fill("#pin", "123456"); p.click("#go"); p.wait_for_selector("#scan"); p.wait_for_timeout(300); shot(p, "09-moved-note")
    assert "moved to Leonard's crew" in p.inner_text("main"), p.inner_text("main")
    p.click("[data-tab=roll]"); p.wait_for_selector("#r-save"); p.click("[data-rf=all]"); p.click("[data-r='w3|sick']"); shot(p, "10-roll"); p.click("#r-save"); p.wait_for_timeout(200)
    roll = p.evaluate("window.__fakeDB[Object.keys(window.__fakeDB).find(k => k.endsWith('_roll'))].roll")
    assert roll["w3"] == "sick" and roll["w1"] == "present", roll
    p.evaluate("window.__shift = 10*3600000")
    p.click("[data-tab=close]"); p.wait_for_selector("#c-close"); shot(p, "11-close")
    m = p.inner_text("main")
    assert "R60.00" in m and "Johan" not in m, m
    assert "m from block D2" in m, m
    locs = p.evaluate("Object.values(window.__fakeDB).filter(v => v.kind === 'att' && v.loc).length")
    assert locs >= 3, locs
    p.click("#c-allout"); p.wait_for_timeout(300); shot(p, "12-close-after")
    p.click("#c-close"); p.wait_for_timeout(300)
    assert not p.query_selector("[data-tab=office]")
    ev = kinds(); print("events:", ev)
    assert "out:w2" not in ev, "Pieter must not clock out Thandi, who is in Leonard's crew"
    assert "out:w3" not in ev, "Johan was never on Pieter's crew"
    p.click("#menu"); p.click("#m-out"); p.wait_for_selector("#who option[value=leonard]", state="attached")
    p.select_option("#who", "leonard"); p.fill("#pin", "654321"); p.click("#go"); p.wait_for_selector("[data-tab=office]")
    p.click("[data-tab=office]"); p.wait_for_timeout(200); shot(p, "13-office-days")
    m = p.inner_text("main")
    assert "Pieter Supervisor's crew" in m and "Not on a crew" in m, m
    p.click("[data-appr=c_u1]"); p.wait_for_timeout(200)
    p.click("[data-ot=export]")
    with p.expect_download() as dl: p.click("#e-pay")
    pay = open(dl.value.path()).read(); print(pay)
    assert "Sipho Dlamini" in pay and "Thandi" not in pay and ",approved," in pay and ",45," in pay, pay
    with p.expect_download() as dl: p.click("#e-cost")
    csv = open(dl.value.path()).read(); print(csv)
    assert "Sipho Dlamini" in csv and "Pruning" in csv and "Pieter Supervisor's crew" in csv and "8001015009087" not in csv
    assert ",2,bin,30.00,60.00,approved" in csv
    sip = [l for l in csv.splitlines() if "Sipho" in l and l.split(",")[6]]
    paidS = float([l for l in pay.splitlines() if "Sipho" in l][0].split(",")[6])
    assert abs(sum(float(l.split(",")[6]) for l in sip) - paidS) < 0.011, (sip, paidS)
    # WORKER FILE (office): employment line, a document in file storage, history; ID photos copied to file storage
    p.click("[data-tab=people]"); p.wait_for_selector("[data-pf=noemp]"); p.click("[data-pf=noemp]"); p.wait_for_timeout(150)
    assert "Sipho Dlamini" in p.inner_text("main")
    p.click("[data-ew=w1]"); p.wait_for_selector("#wf-emp"); assert "No employment line" in p.inner_text(".sheet")
    p.click("#wf-emp"); p.wait_for_selector("#e-ok"); p.select_option("#e-type", "seasonal"); p.fill("#e-start", "2026-11-01"); p.fill("#e-end", "2027-04-30"); p.fill("#e-job", "General farm worker"); p.fill("#e-rate", "31.50"); p.click("#e-ok"); p.wait_for_selector("#wf-emp")
    emp = p.evaluate("Object.values(window.__fakeDB).find(v => v.workerId === 'w1' && v.type === 'seasonal')")
    assert emp and emp["rate"] == 31.5 and emp["end"] == "2027-04-30", emp
    p.click("#wf-emp"); p.wait_for_selector("#e-ok"); p.fill("#e-start", "2026-12-15"); p.fill("#e-end", "2027-04-30"); p.fill("#e-rate", "33"); p.click("#e-ok"); p.wait_for_selector("#wf-emp")
    lines = p.evaluate("Object.values(window.__fakeDB).filter(v => v.workerId === 'w1' && v.rateUnit).map(v => v.start + '>' + v.end + '@' + v.rate).sort()")
    assert lines == ["2026-11-01>2026-12-14@31.5", "2026-12-15>2027-04-30@33"], lines
    p.click("#wf-doc"); p.wait_for_selector("#d-file", state="attached"); p.set_input_files("#d-file", "/home/claude/dreem-clock/test/id_book.png"); p.wait_for_timeout(200); p.click("#d-ok"); p.wait_for_selector("#wf-doc"); p.wait_for_timeout(300)
    assert any("/workers/w1/contract-" in k for k in p.evaluate("Object.keys(window.__fakeFiles)")), p.evaluate("Object.keys(window.__fakeFiles)")
    assert "Signed contract" in p.inner_text(".sheet"), p.inner_text(".sheet")
    # v8.1: a PDF uploads too, and opening a document goes through the rules (no download link) and is logged
    p.click("#wf-doc"); p.wait_for_selector("#d-file", state="attached"); p.select_option("#d-kind", "certificate"); p.set_input_files("#d-file", "/home/claude/dreem-clock/test/contract.pdf"); p.wait_for_timeout(200); p.click("#d-ok"); p.wait_for_selector("#wf-doc"); p.wait_for_timeout(300)
    assert any("/workers/w1/certificate-" in k for k in p.evaluate("Object.keys(window.__fakeFiles)")), "PDF upload"
    assert "Medical" not in p.inner_text(".sheet")
    p.click("[data-open-doc]"); p.wait_for_timeout(400)
    acc = p.evaluate("Object.entries(window.__fakeDB).filter(([k]) => k.includes('/docAccess/')).map(([k, v]) => v.workerId)")
    assert acc == ["w1"], acc
    for pg in p.context.pages[1:]: pg.close()
    p.click("#wf-log"); p.wait_for_selector("#l-ok"); p.select_option("#l-kind", "warning"); p.fill("#l-text", "Late three times this week"); p.click("#l-ok"); p.wait_for_selector("#wf-log"); p.wait_for_timeout(200); shot(p, "14-worker-file")
    assert "Late three times" in p.inner_text(".sheet")
    p.click("#wf-x"); p.wait_for_timeout(100)
    if p.query_selector("#w-copyid"): p.click("#w-copyid"); p.wait_for_timeout(800)
    assert not p.evaluate("Object.entries(window.__fakeDB).filter(([k, v]) => k.includes('/workers/') && v.hasIdPhoto && !v.idDocId).length"), "ID photos copied"
    p.click("[data-tab=office]"); p.wait_for_timeout(200)
    p.click("[data-ot=rates]"); p.wait_for_selector("#rt-add"); p.select_option("#rt-block", "C6"); p.fill("#rt-rate", "35"); p.click("#rt-add"); p.wait_for_timeout(300); shot(p, "13b-rates")
    assert "R35.00" in p.inner_text("main")
    p.click("[data-ot=access]"); p.wait_for_selector("#a-new"); shot(p, "15-office-access")
    # People & access: add a person in Clock (own login, same accounts as Chat), set ticks, make Brian the scan point
    p.click("#a-new"); p.wait_for_selector("#sp-name"); p.fill("#sp-name", "Anna Smit"); p.fill("#sp-id", "Anna"); p.fill("#sp-pin", "222333"); p.select_option("#sp-clock", "supervisor"); p.check("#sp-add"); shot(p, "15b-add-person"); p.click("#sp-ok"); p.wait_for_timeout(300)
    anna = p.evaluate("Object.entries(window.__fakeDB).find(([k,v]) => k.includes('/staff/') && v.staffId === 'anna')")
    assert anna and anna[1]["clock"] == "supervisor" and anna[1]["clockAdd"] is True and anna[1]["createdIn"] == "clock" and anna[1]["companyIds"] == ["dreemfruit"], anna
    assert p.evaluate("window.__fakeDB['orgs/dreem/loginNames/anna'].name") == "Anna Smit" and p.evaluate("!!window.__fakeUsers['anna@staff.dreem-chat.app']")
    p.click("[data-staff=u1]"); p.wait_for_selector("#sp-add"); p.uncheck("#sp-add"); p.click("#sp-ok"); p.wait_for_timeout(200)
    assert p.evaluate("window.__fakeDB['orgs/dreem/staff/u1'].clockAdd") is False
    p.click("[data-staff=u3]"); p.wait_for_selector("#sp-clock"); p.select_option("#sp-clock", "scanpoint"); p.click("#sp-ok"); p.wait_for_timeout(200)
    assert p.evaluate("window.__fakeDB['orgs/dreem/staff/u3'].clock") == "scanpoint"
    # SCAN POINT: only yard scans, no names shown
    p.click("[data-tab=team]"); p.click("#menu"); p.click("#m-out"); p.wait_for_selector("#who option[value=brian]", state="attached")
    p.select_option("#who", "brian"); p.fill("#pin", "111111"); p.click("#go"); p.wait_for_selector(".flash")
    p.evaluate("window.__shift = 11*3600000"); p.evaluate("window.__tag('c3')"); p.wait_for_timeout(200); shot(p, "16-scanpoint")
    assert "Scanned" in p.inner_text(".flash") and "Johan" not in p.inner_text("main"), p.inner_text("main")
    p.evaluate("window.__tag('ffff')"); p.wait_for_timeout(200)
    assert "not known" in p.inner_text(".flash")
    assert kinds().count("att:w3") == 2, kinds()
    assert not p.evaluate("Object.values(window.__fakeDB).filter(v => v.kind === 'att' && v.note === 'Scan point').some(v => v.loc)"), "scan point saves no location"
    # Pieter lost "Can add new workers": he can still give cards but not add people
    p.click("#menu")
    p.wait_for_selector("#who option[value=pieter]", state="attached"); p.select_option("#who", "pieter"); p.fill("#pin", "123456"); p.click("#go"); p.wait_for_selector("#scan")
    p.click("[data-tab=people]"); p.wait_for_timeout(200); shot(p, "17-no-add")
    assert not p.query_selector("#w-new") and "Can add new workers" in p.inner_text("main")
    b.close()
srv.terminate()
print("ERRORS:", errors)
print("UI test passed" if not errors else "UI test had errors")
