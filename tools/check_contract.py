"""StorageBot design fixture check, Python 3.10+, no dependencies or network."""
from pathlib import Path
from collections import Counter
import sqlite3
import json
import sys

ROOT = Path(__file__).resolve().parents[1]
if not __debug__:
    sys.exit("Run without -O so that checks are enabled")
def load(name):
    return (ROOT/name).read_text(encoding="utf-8")
def reject(sql):
    try:
        conn.execute(sql)
    except sqlite3.IntegrityError:
        return
    raise AssertionError("invalid write accepted: "+sql)

scenario = json.loads(load("acceptance/scenario.json"))
conn = sqlite3.connect(":memory:")
conn.executescript(load("db/001_initial.sql"))
assert conn.execute("PRAGMA user_version").fetchone() == (1,)
assert conn.execute("PRAGMA foreign_keys").fetchone() == (1,)
assert conn.execute("PRAGMA integrity_check").fetchone() == ("ok",)
conn.execute("INSERT INTO warehouses VALUES ('demo','simulation','minecraft:overworld','v1',0)")
cfg = load("config/demo.yaml")
assert set(scenario["initial"]) == set(scenario["expected"])
for i, label in enumerate(scenario["initial"]):
    assert "{id: "+label+", kind:" in cfg
    conn.execute("""INSERT INTO containers(id,warehouse_id,label,generation,x,y,z,kind,role,capacity)
        VALUES (?,'demo',?,1,?,64,0,'chest','STORAGE',27)""",(label,label,i))
for item in scenario["expectedTotals"]:
    conn.execute("INSERT INTO item_variants VALUES (?,?,'demo',64,'{}',1)",(item,item))
for rows in scenario["expected"].values():
    assert len(rows) <= scenario["capacity"]
for phase in ("initial","expected"):
    conn.execute("DELETE FROM container_slots")
    for label,rows in scenario[phase].items():
        conn.executemany("INSERT INTO container_slots VALUES (?,?,?,?)",[(label,*row) for row in rows])
    assert not conn.execute("PRAGMA foreign_key_check").fetchall()
def amounts(rows):
    result=Counter()
    for stacks in rows.values():
        for _,name,n in stacks:
            result[name]+=n
    return result
initial=amounts(scenario["initial"])
for event in scenario["events"]:
    if event["type"]=="replace":
        before=next(row for row in scenario["initial"][event["container"]] if row[0]==event["slot"])
        initial[before[1]]-=before[2]
        initial[event["item"]]+=event["count"]
assert initial == amounts(scenario["expected"]) == scenario["expectedTotals"]
available=amounts({k:v for k,v in scenario["expected"].items() if k in ("M1","M2","W1")})
assert available==scenario["expectedAvailable"]
assert scenario["expected"]["OUT"]==scenario["initial"]["OUT"]
assert scenario["expectedInTransit"]==scenario["expectedRemainingMoves"]==0
reject("INSERT INTO container_slots VALUES ('IN',27,'minecraft:oak_log',1)")
reject("INSERT INTO container_slots VALUES ('IN',0,'minecraft:oak_log',65)")
reject("INSERT INTO container_slots VALUES ('IN',0,'missing',1)")
reject("UPDATE container_slots SET qty=0 WHERE container_id='W1'")
reject("UPDATE container_slots SET slot=27 WHERE container_id='M1'")
conn.execute("""INSERT INTO tasks VALUES ('t','demo','TRANSFER',3,'one','v1','QUEUED','{}',0,0,0,0,NULL)""")
reject("""INSERT INTO tasks VALUES ('u','demo','TRANSFER',3,'one','v1','QUEUED','{}',0,0,0,0,NULL)""")
conn.execute("""INSERT INTO transfers VALUES ('t','minecraft:oak_log','IN',1,0,'W1',1,0,8,8,0,'IN_TRANSIT','{}')""")
reject("UPDATE transfers SET phase='COMPLETED'")
reject("UPDATE transfers SET deposited=9")
conn.execute("UPDATE transfers SET deposited=8,phase='COMPLETED'")
conn.commit()
assert conn.execute("PRAGMA integrity_check").fetchone()==("ok",)
assert not conn.execute("PRAGMA foreign_key_check").fetchall()
n=conn.execute("SELECT count(*) FROM sqlite_master WHERE type='table'").fetchone()[0]
assert n==13

print(f"PASS: SQLite v1 ({n} tables), slot/quantity/foreign-key/queue/transfer guards")
print("PASS: scenario arithmetic and output preservation",dict(initial))
print("This checks the specification data only, not a running bot.")

import re
def words(obj, prefix=""):
    if isinstance(obj,dict):
        return {k:v for name,child in obj.items() for k,v in words(child,prefix+"."+name).items()}
    assert isinstance(obj,str) and obj.strip()
    return {prefix:sorted(re.findall(r"{[^{}]+}",obj))}
catalogs=[json.loads(load("locales/"+lang+".json")) for lang in ("zh-CN","en-US")]
assert words(catalogs[0])==words(catalogs[1])
for item in initial:
    for catalog in catalogs:
        namespace,name=item.split(":")
        assert catalog["item"][namespace][name]
print("PASS: bilingual keys, placeholders and scenario items",len(words(catalogs[0])))

before=conn.execute("SELECT * FROM container_slots ORDER BY 1,2").fetchall()
conn.executescript(load("db/002_custom_items.sql"))
assert conn.execute("PRAGMA user_version").fetchone()==(2,)
assert before==conn.execute("SELECT * FROM container_slots ORDER BY 1,2").fetchall()
assert not conn.execute("SELECT * FROM item_variants WHERE movable OR effective_policy!='READ_ONLY'").fetchall()
assert conn.execute("SELECT count(*) FROM item_policies").fetchone()==(5,)
conn.execute("INSERT INTO zones VALUES ('demo','minerals','{}')")
conn.execute("INSERT INTO categories VALUES ('demo','tickets','minerals',100,'{}')")
paper=json.loads(load('acceptance/custom-paper.json'))
for item in json.loads(load(paper['rules']))['items']:
    conn.execute("INSERT INTO logical_items VALUES ('demo',?,?,?,?,?,?)",(item['id'],item['baseId'],item['names']['zh-CN'],item['names']['en-US'],item['category'],item['policy']))
    for rule in item['rules']:
        conn.execute("INSERT INTO item_match_rules VALUES ('demo',?,?,?,?,1)",(rule['id'],item['id'],rule['priority'],json.dumps(rule['match'])))
reject("UPDATE logical_items SET policy='INVALID'")
assert amounts(paper['initial'])==amounts(paper['expected'])
assert sum(amounts(paper['expected']).values())==sum(paper['expectedObserved'].values())
assert paper['initial']['IN'][2:]==paper['expected']['IN']
assert paper['expected']['M2']==[[0,'ticket',8],[1,'ticket',16]]
multi=json.loads(load('acceptance/custom-materials.json'))
assert len(set(c['baseId'] for c in multi['cases']))>=10
for case in multi['cases']:
    if case['recognition'] in ('UNKNOWN','UNPARSEABLE'):
        assert case['effectivePolicy']=='READ_ONLY'
assert not conn.execute("PRAGMA foreign_key_check").fetchall()
assert conn.execute("PRAGMA integrity_check").fetchone()==('ok',)

print("PASS: v2 migration, retained slots, default policy, custom rule examples and multi-material fixture consistency")

conn.executescript(load('db/003_recovery.sql'))
assert conn.execute('pragma user_version').fetchone()==(3,)
assert conn.execute("SELECT health,auth_policy,grant_binding FROM runtime_state WHERE warehouse_id='demo'").fetchone()==('RESTRICTED','SESSION_RECOVERY',None)
assert before==conn.execute("SELECT * FROM container_slots ORDER BY 1,2").fetchall()
reject("UPDATE runtime_state SET grant_binding='bad', granted_ms=1")
conn.execute("UPDATE runtime_state SET auth_policy='PERSISTENT',grant_binding='local-ref',granted_ms=1")
reject("UPDATE runtime_state SET latch='STOP'")
conn.execute("UPDATE runtime_state SET latch='STOP',grant_binding=NULL,granted_ms=NULL")
insert="""INSERT INTO blockages(id,warehouse_id,scope,scope_key,operation,reason_code,severity,confidence,policy,breaker,first_ms,last_ms)
VALUES('b','demo','CONTAINER','M1','WITHDRAW','PERMISSION_DENIED',2,'CONFIRMED','ON_CHANGE','OPEN',0,0)"""
conn.execute(insert)
reject(insert.replace("'b'","'b2'"))
reject("UPDATE blockages SET due_ms=100")
reject("UPDATE blockages SET policy='AUTO'")
probe="INSERT INTO recovery_attempts(blockage_id,epoch,trigger_kind,started_ms,result) VALUES('b',1,'CHANGE',1,'RUNNING')"
conn.execute(probe)
reject(probe)
conn.execute("UPDATE recovery_attempts SET result='ABORTED',finished_ms=2")
conn.commit()
assert not conn.execute("PRAGMA foreign_key_check").fetchall()
assert conn.execute("PRAGMA integrity_check").fetchone()==('ok',)
assert conn.execute("SELECT count(*) FROM sqlite_master WHERE type='table'").fetchone()==(22,)
cfg=json.loads(load('config/recovery.yaml'))
cases=json.loads(load('acceptance/recovery.json'))['cases']
assert len({x['id'] for x in cases})==6
a,b=cfg['delayMs']['OPEN_TIMEOUT']
c=next(x for x in cases if x['id']=='backoff')
assert [t+min(b,a*cfg['backoffFactor']**i) for i,(t,_) in enumerate(c['events'])]==c['expected']['nextDueMs']
assert re.findall(r'^\| A(\d+) ',load('DESIGN.md'),re.M)==[f'{x:02d}' for x in range(1,101)]
print('PASS: v3 migration, 22 tables, retained inventory, permission/lease/probe guards, fixture backoff and A01-A55')


conn.executescript(load('db/004_orders.sql'))
assert conn.execute('pragma user_version').fetchone()==(4,)
assert before==conn.execute("SELECT * FROM container_slots ORDER BY 1,2").fetchall()
o=json.loads(load('acceptance/orders.json'))
cfg=json.loads(load(o['config']))
assert {c['via'] for c in o['cases']}==set(cfg['channels'])
assert set(cfg['dynamicPool'])=={x['id'] for x in o['extraOutputs']}
assert not set(cfg['fixedLabels']).intersection(cfg['dynamicPool'])
conn.execute("UPDATE containers SET role='OUTPUT' WHERE label='OUT'")
conn.execute("INSERT INTO trusted_players(id,warehouse_id,player_uuid,permissions_json,updated_ms) VALUES ('p','demo',?,'{}',0)",(o['simTrustedUuid'],))
insert="""INSERT INTO orders(id,warehouse_id,channel,owner_key,player_id,trust_version,request_key,body_digest,mode,fixed_label,status,created_ms,updated_ms) VALUES('q1','demo','WHISPER','p','p',1,'k1','body','FIXED','OUT','QUEUED',0,0)"""
conn.execute(insert)
reject(insert.replace('q1','q2'))
conn.execute(insert.replace('q1','q2').replace('k1','k2'))
conn.execute(insert.replace('q1','q3').replace('k1','k3').replace("'OUT'","'OTHER'"))
claim="INSERT INTO output_claims VALUES('c1','q1','OUT','RESERVED',0,NULL)"
reject(claim.replace('q1','q3'))
reject(claim.replace("'OUT'","'M1'"))
conn.execute(claim)
claim2=claim.replace('c1','c2').replace('q1','q2')
reject(claim2)
conn.execute("UPDATE output_claims SET state='RELEASED',released_ms=1 WHERE id='c1'")
conn.execute(claim2)
conn.execute("INSERT INTO order_lines VALUES('l1','q1','minecraft:iron_ingot',5,0)")
reject("UPDATE order_lines SET delivered=6")
conn.commit()
assert not conn.execute("PRAGMA foreign_key_check").fetchall()
assert conn.execute("PRAGMA integrity_check").fetchone()==('ok',)
assert conn.execute("SELECT count(*) FROM sqlite_master WHERE type='table'").fetchone()==(29,)
print("PASS: v4 migration, retained inventory, 29 tables, order deduplication, fixed output, exclusive claims, delivery cap, four channels, A01-A75")


conn.executescript(load("db/005_survival.sql"))
assert conn.execute("pragma user_version").fetchone()==(5,)
assert before==conn.execute("SELECT * FROM container_slots ORDER BY 1,2").fetchall()
reject("INSERT INTO supply_sources VALUES('OUT',1)")
conn.execute("UPDATE containers SET role='READ_ONLY' WHERE id='O1'")
conn.execute("INSERT INTO supply_sources VALUES('O1',1)")
reject("UPDATE containers SET role='OUTPUT' WHERE id='O1'")
conn.execute("INSERT INTO item_variants(id,registry_name,mc_version,max_stack,canonical_data,movable) VALUES ('bread','minecraft:bread','demo',64,'{}',1)")
action="INSERT INTO survival_actions VALUES('s','demo',1,'EAT',NULL,'bread',1,NULL,0,'INTENT','{}',NULL)"
conn.execute(action)
reject(action.replace("'s'","'s2'"))
reject("UPDATE survival_actions SET state='CONFIRMED'")
conn.execute("INSERT INTO death_cases(id,warehouse_id,epoch,died_ms,phase,before_json) VALUES('d','demo',1,1,'DEAD','{}')")
reject("UPDATE death_cases SET phase='VERIFIED'")
conn.execute("UPDATE death_cases SET home_intent_ms=10")
reject("UPDATE death_cases SET home_intent_ms=20")
assert conn.execute('pragma integrity_check').fetchone()==('ok',)
assert not conn.execute('pragma foreign_key_check').fetchall()
assert conn.execute("SELECT count(*) FROM sqlite_master WHERE type='table'").fetchone()==(32,)
fixture=json.loads(load('acceptance/survival.json'))
profile=json.loads(load(fixture['profile']))
assert profile['hunger']['target']==20 and not profile['death']['home']['enabled']
assert fixture['addContainer']['id'] in profile['supply']['sources']
for case in fixture['cases']:
    assert case.get('homeCalls',0)<=int(case.get('enableHome',False))
    if 'afterReserve' in case:
        assert case['reserve']+case.get('restock',0)-case.get('eat',0)==case['afterReserve']
    if 'unaccounted' in case:
        assert case['unaccounted']==case['beforeCargo']-case['afterCargo']
conn.close()
print('PASS: v5, 32 tables, supply isolation, action and home guards, A01-A100, fixture count',len(fixture['cases']))


w=profile['supply']['warehouse']
assert w['enabled'] is False
for c in json.loads(load('acceptance/warehouse-food.json')):
    cap=max(0,c['stock']-c['reserved']-w['minRemainingPerFood'])
    gap=max(0,profile['supply']['targetReserve']-c['supply'])
    assert c['expectedFromWarehouse']==(min(cap,gap) if c['enabled'] and c['item'] in w['allowedFoods'] else 0)
print("PASS: warehouse food defaults, allowlist and reserve examples")
