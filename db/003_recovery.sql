PRAGMA foreign_keys=ON;
BEGIN IMMEDIATE;
CREATE TABLE blockages(
 id TEXT PRIMARY KEY NOT NULL, warehouse_id TEXT NOT NULL REFERENCES warehouses,
 scope TEXT NOT NULL CHECK(scope IN ('TASK','SLOT','VARIANT','LOGICAL_ITEM','BASE_ITEM','ITEM_CONTAINER','CONTAINER','PATH','ZONE','GLOBAL')),
 scope_key TEXT NOT NULL, operation TEXT NOT NULL, reason_code TEXT NOT NULL,
 severity INTEGER NOT NULL CHECK(severity BETWEEN 0 AND 4),
 confidence TEXT NOT NULL CHECK(confidence IN ('UNKNOWN','PROBABLE','CONFIRMED')),
 policy TEXT NOT NULL CHECK(policy IN ('AUTO','VERIFY','ON_CHANGE','MANUAL')),
 breaker TEXT NOT NULL CHECK(breaker IN ('OPEN','HALF_OPEN','CLOSED')),
 first_ms INTEGER NOT NULL,last_ms INTEGER NOT NULL, due_ms INTEGER,
 failures INTEGER NOT NULL DEFAULT 1 CHECK(failures>=0), successes INTEGER NOT NULL DEFAULT 0 CHECK(successes>=0),
 epoch INTEGER NOT NULL DEFAULT 1, resolved_ms INTEGER, evidence_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(evidence_json)),
 CHECK((breaker='CLOSED')=(resolved_ms IS NOT NULL)),
 CHECK(policy NOT IN ('ON_CHANGE','MANUAL') OR due_ms IS NULL),
 CHECK(reason_code NOT IN ('PERMISSION_DENIED','ITEM_DENIED') OR policy IN ('ON_CHANGE','MANUAL'))
);
CREATE UNIQUE INDEX active_blockage ON blockages(warehouse_id,scope,scope_key,operation,reason_code) WHERE resolved_ms IS NULL;
CREATE INDEX due_blockage ON blockages(warehouse_id,due_ms) WHERE resolved_ms IS NULL;
CREATE TABLE blockage_history(
 id INTEGER PRIMARY KEY, blockage_id TEXT NOT NULL REFERENCES blockages,
 task_id TEXT REFERENCES tasks, event TEXT NOT NULL, at_ms INTEGER NOT NULL,
 detail_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(detail_json))
);
CREATE TABLE container_capabilities(
 container_id TEXT NOT NULL REFERENCES containers, operation TEXT NOT NULL CHECK(operation IN ('OPEN','READ','WITHDRAW','DEPOSIT')),
 state TEXT NOT NULL CHECK(state IN ('UNKNOWN','ALLOWED','DENIED','TEMPORARILY_BLOCKED','UNSUPPORTED')),
 checked_ms INTEGER NOT NULL, reason_code TEXT, PRIMARY KEY(container_id,operation)
);
CREATE TABLE recovery_attempts(
 id INTEGER PRIMARY KEY, blockage_id TEXT NOT NULL REFERENCES blockages,
 epoch INTEGER NOT NULL, trigger_kind TEXT NOT NULL, started_ms INTEGER NOT NULL, finished_ms INTEGER,
 result TEXT NOT NULL CHECK(result IN ('RUNNING','PASS','FAIL','STALE','ABORTED')),
 CHECK((result='RUNNING')=(finished_ms IS NULL))
);
CREATE UNIQUE INDEX one_probe ON recovery_attempts(blockage_id) WHERE result='RUNNING';
CREATE TABLE runtime_state(
 warehouse_id TEXT PRIMARY KEY NOT NULL REFERENCES warehouses,
 health TEXT NOT NULL DEFAULT 'RESTRICTED' CHECK(health IN ('NORMAL','DEGRADED','RESTRICTED','RECOVERING','PAUSED')),
 latch TEXT NOT NULL DEFAULT 'NONE' CHECK(latch IN ('NONE','PAUSE','STOP','REVIEW')),
 auth_policy TEXT NOT NULL DEFAULT 'SESSION_RECOVERY' CHECK(auth_policy IN ('MANUAL','SESSION_RECOVERY','PERSISTENT')),
 connection_epoch INTEGER NOT NULL DEFAULT 0, grant_binding TEXT, granted_ms INTEGER,
 CHECK(grant_binding IS NULL OR (auth_policy='PERSISTENT' AND latch='NONE' AND granted_ms IS NOT NULL))
);
INSERT INTO runtime_state(warehouse_id) SELECT id FROM warehouses;
CREATE TRIGGER runtime_warehouse AFTER INSERT ON warehouses BEGIN
 INSERT INTO runtime_state(warehouse_id) VALUES(NEW.id);
END;
ALTER TABLE tasks ADD COLUMN recovery_state TEXT CHECK(recovery_state IN ('BLOCKED','WAITING_RECOVERY','RECOVERING','REPLANNING'));
PRAGMA user_version=3;
COMMIT;
