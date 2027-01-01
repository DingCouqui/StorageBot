PRAGMA foreign_keys=ON;
BEGIN IMMEDIATE;
ALTER TABLE warehouses ADD COLUMN rule_revision INTEGER NOT NULL DEFAULT 0 CHECK(rule_revision>=0);
CREATE TABLE item_policies(
 code TEXT PRIMARY KEY NOT NULL CHECK(code IN ('NORMAL','MOVE_WHOLE_STACK','NO_MERGE','READ_ONLY','IGNORE'))
);
INSERT INTO item_policies VALUES ('NORMAL'),('MOVE_WHOLE_STACK'),('NO_MERGE'),('READ_ONLY'),('IGNORE');
CREATE TABLE logical_items(
 warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
 id TEXT NOT NULL, base_id TEXT NOT NULL, zh_cn TEXT NOT NULL, en_us TEXT NOT NULL,
 category_id TEXT, policy TEXT NOT NULL DEFAULT 'READ_ONLY' REFERENCES item_policies(code),
 PRIMARY KEY(warehouse_id,id),
 FOREIGN KEY(warehouse_id,category_id) REFERENCES categories(warehouse_id,id),
 CHECK(category_id IS NOT NULL OR policy IN ('READ_ONLY','IGNORE'))
);
CREATE TABLE item_match_rules(
 warehouse_id TEXT NOT NULL, id TEXT NOT NULL, logical_id TEXT NOT NULL,
 priority INTEGER NOT NULL CHECK(priority BETWEEN 0 AND 1000),
 conditions_json TEXT NOT NULL CHECK(json_valid(conditions_json) AND json_type(conditions_json)='object'),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 PRIMARY KEY(warehouse_id,id),
 FOREIGN KEY(warehouse_id,logical_id) REFERENCES logical_items(warehouse_id,id)
);
CREATE TABLE rule_history(
 warehouse_id TEXT NOT NULL REFERENCES warehouses(id), revision INTEGER NOT NULL CHECK(revision>0),
 rules_json TEXT NOT NULL CHECK(json_valid(rules_json)), applied_ms INTEGER NOT NULL,
 PRIMARY KEY(warehouse_id,revision)
);
ALTER TABLE item_variants ADD COLUMN recognition TEXT NOT NULL DEFAULT 'PENDING'
 CHECK(recognition IN ('PENDING','VANILLA','MATCHED','UNKNOWN','CONFLICT','UNPARSEABLE'));
ALTER TABLE item_variants ADD COLUMN logical_id TEXT;
ALTER TABLE item_variants ADD COLUMN evaluated_revision INTEGER NOT NULL DEFAULT -1;
ALTER TABLE item_variants ADD COLUMN effective_policy TEXT NOT NULL DEFAULT 'READ_ONLY' CHECK(effective_policy IN ('NORMAL','MOVE_WHOLE_STACK','NO_MERGE','READ_ONLY','IGNORE'));
UPDATE item_variants SET movable=0;
CREATE INDEX variants_recognition ON item_variants(recognition,logical_id);
PRAGMA user_version=2;
COMMIT;

