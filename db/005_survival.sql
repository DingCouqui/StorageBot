PRAGMA foreign_keys=ON;
BEGIN IMMEDIATE;
CREATE TABLE supply_sources(
 container_id TEXT PRIMARY KEY NOT NULL REFERENCES containers,
 priority INTEGER NOT NULL CHECK(priority>=0)
);
CREATE TRIGGER supply_guard BEFORE INSERT ON supply_sources
WHEN NOT EXISTS(SELECT 1 FROM containers WHERE id=NEW.container_id AND role='READ_ONLY' AND retired_ms IS NULL)
BEGIN SELECT RAISE(ABORT,'invalid supply source'); END;
CREATE TRIGGER supply_fixed BEFORE UPDATE OF container_id ON supply_sources
BEGIN SELECT RAISE(ABORT,'rebind supply explicitly'); END;
CREATE TRIGGER supply_role BEFORE UPDATE OF role ON containers
WHEN NEW.role!='READ_ONLY' AND EXISTS(SELECT 1 FROM supply_sources WHERE container_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'detach supply first'); END;
CREATE TABLE survival_actions(
 id TEXT PRIMARY KEY NOT NULL, warehouse_id TEXT NOT NULL REFERENCES warehouses,
 epoch INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('EAT','RESTOCK')),
 source_id TEXT REFERENCES supply_sources(container_id) ON DELETE SET NULL,
 variant_id TEXT NOT NULL REFERENCES item_variants, planned INTEGER NOT NULL CHECK(planned>0),
 actual INTEGER CHECK(actual BETWEEN 0 AND planned), started_ms INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('INTENT','CONFIRMED','ABORTED','REVIEW')),
 before_json TEXT NOT NULL CHECK(json_valid(before_json)),after_json TEXT CHECK(json_valid(after_json)),
 CHECK(kind!='EAT' OR planned=1),
 CHECK(state!='CONFIRMED' OR (actual IS NOT NULL AND actual>0 AND after_json IS NOT NULL))
);
CREATE UNIQUE INDEX one_survival_action ON survival_actions(warehouse_id) WHERE state IN ('INTENT','REVIEW');
CREATE TABLE death_cases(
 id TEXT PRIMARY KEY NOT NULL, warehouse_id TEXT NOT NULL REFERENCES warehouses,
 epoch INTEGER NOT NULL, died_ms INTEGER NOT NULL, task_id TEXT REFERENCES tasks,
 phase TEXT NOT NULL CHECK(phase IN ('DEAD','RESPAWNING','LOCATING','RETURNING','RECONCILING','REVIEW','VERIFIED','CLOSED')),
 before_json TEXT NOT NULL CHECK(json_valid(before_json)),after_json TEXT CHECK(json_valid(after_json)),
 respawn_intent_ms INTEGER,home_intent_ms INTEGER,reason TEXT,
 UNIQUE(warehouse_id,epoch),
 CHECK(phase!='VERIFIED' OR after_json IS NOT NULL)
);
CREATE TRIGGER single_home BEFORE UPDATE OF home_intent_ms ON death_cases
WHEN OLD.home_intent_ms IS NOT NULL AND NEW.home_intent_ms IS NOT OLD.home_intent_ms
BEGIN SELECT RAISE(ABORT,'home already requested'); END;
PRAGMA user_version=5;
COMMIT;
