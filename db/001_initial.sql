-- StorageBot / SQLite. Set foreign_keys and busy_timeout on EVERY connection.
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = FULL;
PRAGMA busy_timeout = 5000;
BEGIN IMMEDIATE;
CREATE TABLE warehouses (
 id TEXT PRIMARY KEY NOT NULL, server_key TEXT NOT NULL, dimension TEXT NOT NULL,
 config_version TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
 UNIQUE(id,server_key,dimension)
);
CREATE TABLE zones (
 warehouse_id TEXT NOT NULL REFERENCES warehouses, id TEXT NOT NULL, bounds_json TEXT NOT NULL,
 PRIMARY KEY(warehouse_id,id)
);
CREATE TABLE categories (
 warehouse_id TEXT NOT NULL, id TEXT NOT NULL, zone_id TEXT NOT NULL,
 priority INTEGER NOT NULL, rule_json TEXT NOT NULL,
 PRIMARY KEY(warehouse_id,id),
 FOREIGN KEY(warehouse_id,zone_id) REFERENCES zones(warehouse_id,id)
);
CREATE TABLE containers (
 id TEXT PRIMARY KEY NOT NULL, warehouse_id TEXT NOT NULL REFERENCES warehouses,
 label TEXT NOT NULL, generation INTEGER NOT NULL CHECK(generation>0),
 x INTEGER NOT NULL, y INTEGER NOT NULL, z INTEGER NOT NULL, other_half_json TEXT,
 kind TEXT NOT NULL CHECK(kind IN ('chest','double_chest','barrel')),
 role TEXT NOT NULL CHECK(role IN ('INPUT','STORAGE','MIXED','OUTPUT','OVERFLOW','EXCEPTION','READ_ONLY','IGNORED')),
 zone_id TEXT, category_id TEXT, capacity INTEGER NOT NULL,
 sync_state TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK(sync_state IN ('UNKNOWN','SYNCED','DIRTY','STALE')),
 usage_state TEXT NOT NULL DEFAULT 'IDLE' CHECK(usage_state IN ('IDLE','PLAYER_ACTIVE','BOT_ACTIVE','RESERVED','COOLDOWN')),
 availability TEXT NOT NULL DEFAULT 'UNLOADED' CHECK(availability IN ('AVAILABLE','UNLOADED','UNREACHABLE','BLOCKED','MISSING')),
 version INTEGER NOT NULL DEFAULT 0 CHECK(version>=0), dirty_seq INTEGER NOT NULL DEFAULT 0,
 scanned_ms INTEGER, changed_ms INTEGER, dirty_ms INTEGER, cooldown_until_ms INTEGER, retired_ms INTEGER,
 CHECK((kind='double_chest' AND capacity=54 AND other_half_json IS NOT NULL) OR
       (kind!='double_chest' AND capacity=27 AND other_half_json IS NULL)),
 FOREIGN KEY(warehouse_id,zone_id) REFERENCES zones(warehouse_id,id),
 FOREIGN KEY(warehouse_id,category_id) REFERENCES categories(warehouse_id,id),
 UNIQUE(warehouse_id,x,y,z,generation)
);
CREATE UNIQUE INDEX container_live ON containers(warehouse_id,x,y,z) WHERE retired_ms IS NULL;
CREATE UNIQUE INDEX label_live ON containers(warehouse_id,label) WHERE retired_ms IS NULL;
CREATE INDEX due ON containers(warehouse_id,sync_state,scanned_ms);
CREATE TABLE item_variants (
 id TEXT PRIMARY KEY NOT NULL, registry_name TEXT NOT NULL, mc_version TEXT NOT NULL,
 max_stack INTEGER NOT NULL CHECK(max_stack>0), canonical_data TEXT NOT NULL,
 movable INTEGER NOT NULL CHECK(movable IN (0,1)), UNIQUE(registry_name,mc_version,canonical_data)
);
CREATE TABLE container_slots (
 container_id TEXT NOT NULL REFERENCES containers, slot INTEGER NOT NULL CHECK(slot>=0),
 variant_id TEXT NOT NULL REFERENCES item_variants, qty INTEGER NOT NULL CHECK(qty>0),
 PRIMARY KEY(container_id,slot)
);
CREATE INDEX by_variant ON container_slots(variant_id,container_id);
CREATE TRIGGER guard_slot BEFORE INSERT ON container_slots
WHEN NEW.slot >= (SELECT capacity FROM containers WHERE id=NEW.container_id)
 OR NEW.qty > (SELECT max_stack FROM item_variants WHERE id=NEW.variant_id)
BEGIN SELECT RAISE(ABORT,'slot or quantity out of range'); END;
CREATE TRIGGER guard_slot_update BEFORE UPDATE ON container_slots
WHEN NEW.slot >= (SELECT capacity FROM containers WHERE id=NEW.container_id)
 OR NEW.qty > (SELECT max_stack FROM item_variants WHERE id=NEW.variant_id)
BEGIN SELECT RAISE(ABORT,'slot or quantity out of range'); END;
CREATE TABLE scan_sessions (
 id TEXT PRIMARY KEY NOT NULL, warehouse_id TEXT NOT NULL REFERENCES warehouses,
 started_ms INTEGER NOT NULL, finished_ms INTEGER, state TEXT NOT NULL CHECK(state IN ('RUNNING','COMPLETE','PARTIAL','CANCELLED')),
 coverage_json TEXT NOT NULL
);
CREATE TABLE tasks (
 id TEXT PRIMARY KEY NOT NULL, warehouse_id TEXT NOT NULL REFERENCES warehouses,
 kind TEXT NOT NULL, priority INTEGER NOT NULL CHECK(priority BETWEEN 0 AND 8),
 dedupe_key TEXT NOT NULL, config_version TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('QUEUED','RUNNING','WAITING','REVIEW','DONE','CANCELLED','FAILED')),
 payload_json TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, due_ms INTEGER NOT NULL,
 created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL, error_code TEXT
);
CREATE UNIQUE INDEX active_work ON tasks(warehouse_id,dedupe_key)
 WHERE status IN ('QUEUED','RUNNING','WAITING','REVIEW');
CREATE INDEX ready_queue ON tasks(warehouse_id,status,priority,due_ms);
CREATE TABLE transfers (
 task_id TEXT PRIMARY KEY NOT NULL REFERENCES tasks, variant_id TEXT NOT NULL REFERENCES item_variants,
 src TEXT NOT NULL REFERENCES containers, src_slot INTEGER NOT NULL CHECK(src_slot>=0), src_version INTEGER NOT NULL,
 dst TEXT NOT NULL REFERENCES containers, dst_slot INTEGER NOT NULL CHECK(dst_slot>=0), dst_version INTEGER NOT NULL,
 planned INTEGER NOT NULL CHECK(planned>0), taken INTEGER NOT NULL DEFAULT 0, deposited INTEGER NOT NULL DEFAULT 0,
 phase TEXT NOT NULL CHECK(phase IN ('PLANNED','VALIDATING','WITHDRAWING','IN_TRANSIT','DEPOSITING','VERIFYING','COMPLETED','RECOVERING','REVIEW','CANCELLED')),
 before_json TEXT NOT NULL, CHECK(src<>dst OR src_slot<>dst_slot),
 CHECK(deposited>=0 AND deposited<=taken AND taken<=planned),
 CHECK(phase<>'COMPLETED' OR (taken=planned AND deposited=planned))
);
CREATE TABLE reservations (
 container_id TEXT PRIMARY KEY NOT NULL REFERENCES containers,
 task_id TEXT NOT NULL REFERENCES tasks, expires_ms INTEGER NOT NULL
);
CREATE TABLE transfer_steps (
 task_id TEXT NOT NULL REFERENCES transfers, seq INTEGER NOT NULL, action TEXT NOT NULL,
 intent_ms INTEGER NOT NULL, confirmed_ms INTEGER, before_json TEXT NOT NULL, after_json TEXT,
 PRIMARY KEY(task_id,seq)
);
CREATE TABLE inventory_changes (
 id INTEGER PRIMARY KEY, warehouse_id TEXT NOT NULL REFERENCES warehouses, revision INTEGER NOT NULL,
 container_id TEXT NOT NULL REFERENCES containers, slot INTEGER NOT NULL,
 old_variant TEXT REFERENCES item_variants, old_qty INTEGER NOT NULL CHECK(old_qty>=0),
 new_variant TEXT REFERENCES item_variants, new_qty INTEGER NOT NULL CHECK(new_qty>=0),
 cause TEXT NOT NULL CHECK(cause IN ('BASELINE','EXTERNAL','BOT','RECONCILE','UNKNOWN')),
 task_id TEXT REFERENCES tasks, observed_ms INTEGER NOT NULL,
 UNIQUE(warehouse_id,revision,container_id,slot)
);
CREATE TABLE command_keys (
 warehouse_id TEXT NOT NULL REFERENCES warehouses, command_key TEXT NOT NULL, body_digest TEXT NOT NULL,
 result_json TEXT NOT NULL, created_ms INTEGER NOT NULL, PRIMARY KEY(warehouse_id,command_key)
);
PRAGMA user_version=1;
COMMIT;
