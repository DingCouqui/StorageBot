PRAGMA foreign_keys=ON;
BEGIN IMMEDIATE;
CREATE TABLE trusted_players(
 id TEXT PRIMARY KEY NOT NULL, warehouse_id TEXT NOT NULL REFERENCES warehouses,
 player_uuid TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN(0,1)),
 permissions_json TEXT NOT NULL CHECK(json_valid(permissions_json)), version INTEGER NOT NULL DEFAULT 1,
 expires_ms INTEGER, updated_ms INTEGER NOT NULL, UNIQUE(warehouse_id,player_uuid)
);
CREATE TABLE web_grants(
 id TEXT PRIMARY KEY NOT NULL, player_id TEXT NOT NULL REFERENCES trusted_players,
 player_version INTEGER NOT NULL, token_digest TEXT NOT NULL UNIQUE,
 expires_ms INTEGER NOT NULL, revoked_ms INTEGER
);
CREATE TABLE orders(
 id TEXT PRIMARY KEY NOT NULL, warehouse_id TEXT NOT NULL REFERENCES warehouses,
 channel TEXT NOT NULL CHECK(channel IN ('WHISPER','PUBLIC','WEB','CONSOLE')),
 owner_key TEXT NOT NULL, player_id TEXT REFERENCES trusted_players, trust_version INTEGER,
 request_key TEXT NOT NULL, body_digest TEXT NOT NULL,
 mode TEXT NOT NULL CHECK(mode IN ('FIXED','DYNAMIC')), fixed_label TEXT,
 status TEXT NOT NULL CHECK(status IN ('QUEUED','WAITING','PICKING','DELIVERING','CANCELLING','REVIEW','DELIVERED','PARTIAL','CANCELLED','FAILED')),
 version INTEGER NOT NULL DEFAULT 1, created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL,
 CHECK((mode='FIXED' AND fixed_label IS NOT NULL) OR (mode='DYNAMIC' AND fixed_label IS NULL)),
 CHECK(channel NOT IN ('WHISPER','PUBLIC') OR player_id IS NOT NULL),
 CHECK(player_id IS NULL OR trust_version IS NOT NULL),
 UNIQUE(warehouse_id,owner_key,request_key)
);
CREATE TABLE order_lines(
 id TEXT PRIMARY KEY NOT NULL, order_id TEXT NOT NULL REFERENCES orders,
 variant_id TEXT NOT NULL REFERENCES item_variants, requested INTEGER NOT NULL CHECK(requested>0),
 delivered INTEGER NOT NULL DEFAULT 0 CHECK(delivered BETWEEN 0 AND requested),
 UNIQUE(order_id,variant_id)
);
CREATE TABLE order_allocations(
 id TEXT PRIMARY KEY NOT NULL,line_id TEXT NOT NULL REFERENCES order_lines,
 container_id TEXT NOT NULL REFERENCES containers, slot INTEGER NOT NULL CHECK(slot>=0),
 snapshot_version INTEGER NOT NULL, qty INTEGER NOT NULL CHECK(qty>0),
 task_id TEXT UNIQUE REFERENCES tasks,
 state TEXT NOT NULL CHECK(state IN ('HELD','TAKEN','DELIVERED','RETURNED','RELEASED','REVIEW'))
);
CREATE INDEX source_holds ON order_allocations(container_id,slot,state);
CREATE TABLE output_claims(
 id TEXT PRIMARY KEY NOT NULL, order_id TEXT NOT NULL REFERENCES orders,
 container_id TEXT NOT NULL REFERENCES containers,
 state TEXT NOT NULL CHECK(state IN ('RESERVED','FILLING','AWAITING_EMPTY','REVIEW','RELEASED')),
 acquired_ms INTEGER NOT NULL, released_ms INTEGER,
 CHECK((state='RELEASED')=(released_ms IS NOT NULL))
);
CREATE UNIQUE INDEX one_box_owner ON output_claims(container_id) WHERE released_ms IS NULL;
CREATE UNIQUE INDEX one_order_box ON output_claims(order_id) WHERE released_ms IS NULL;
CREATE TRIGGER output_only BEFORE INSERT ON output_claims
WHEN NOT EXISTS(SELECT 1 FROM containers c JOIN orders o ON c.warehouse_id=o.warehouse_id
 WHERE c.id=NEW.container_id AND o.id=NEW.order_id AND c.retired_ms IS NULL AND c.role='OUTPUT'
 AND (o.mode='DYNAMIC' OR o.fixed_label=c.label))
BEGIN SELECT RAISE(ABORT,'invalid output'); END;
CREATE TRIGGER immutable_claim BEFORE UPDATE OF order_id,container_id ON output_claims
BEGIN SELECT RAISE(ABORT,'create new claim'); END;
CREATE TABLE order_events(
 id INTEGER PRIMARY KEY,order_id TEXT NOT NULL REFERENCES orders,
 event_key TEXT NOT NULL, code TEXT NOT NULL, at_ms INTEGER NOT NULL,
 UNIQUE(order_id,event_key)
);
PRAGMA user_version=4;
COMMIT;
