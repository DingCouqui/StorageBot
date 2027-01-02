# StorageBot operations and recovery

The default simulation keeps physical slots in memory and verified snapshots, tasks and intents in SQLite. The dashboard shows the last observation. Real-server observation is experimental. Real inventory writes are disabled by default. See [PROGRESS.md](PROGRESS.md) for coverage and remaining work.

## Windows PowerShell and Linux

Use Node 24 and npm 11 from this directory. The lock pins Mineflayer 4.39.1 and better-sqlite3 13.2.0. The first install requires npm registry access. This project's .npmrc skips lifecycle scripts because the SQLite package ships native prebuilds and npm 11 can attempt an unnecessary node-gyp rebuild during ci. Use supported Windows or Linux x64/arm64 binaries. If a native build is required, prepare Python 3 and Visual Studio Build Tools with Desktop development with C++ on Windows, or Python 3, make and g++ on Linux. Build the approved native dependency separately using its build-release script. Never copy node_modules across platforms.

```sh
python tools/check_contract.py
npm ci
npm run check:config -- --lang en-US
npm run db:migrate
npm run verify
npm run demo
npm run demo:custom
npm run demo:recovery
npm run demo:orders
npm run demo:survival
npm start
```

On Linux use python3 where required. verify builds both applications and runs all demos. Use npm run build for a standalone build or npm run dev for the web build and tsx server. Optional npm run test:browser uses the compiled application and an installed Edge on Windows or Chrome on Linux.

No .env is required. To create one in PowerShell use `if (!(Test-Path .env)) { Copy-Item .env.example .env }`. On Linux use `cp -n .env.example .env`. The dashboard is restricted to http://127.0.0.1:3100. Run `Invoke-RestMethod http://127.0.0.1:3100/api/v1/status` in PowerShell or `curl -fsS http://127.0.0.1:3100/api/v1/status` on Linux. Inspect mode, health, armed, latch and coverage separately. Keep terminal output private and configure external log rotation for 14 days.

## Using the warehouse

- Choose English or 简体中文 in the header. Search by English name, Chinese name, short ID or registry name. Click an item for its locations or a container for its slots. Available stock excludes reserved quantities, stale observations, supply, output, exceptions and cargo in transit.
- The dashboard starts read-only. Provide a random STORAGEBOT_ADMIN_TOKEN through a private environment and restart to enable administration. The browser holds tokens in memory. Run `npm start -- --help --lang en-US` for console help. Pause and emergency stop revoke authorization. Resume does not arm. After a complete simulation survey use Settings or `arm <warehouseId> <configVersion>`. Observation mode refuses write authorization. The local live profile is described below.
- The trusted player editor accepts a verified UUID, expires (UTC milliseconds or null), channels, actions, modes, fixedLabels and maxUnits. Issue a temporary personal grant separately and deliver it through a private channel. Changes invalidate earlier grants. Never share the administrator token. Local commands include trust list, trust add <JSON> CONFIRM, trust update <id> <JSON> CONFIRM and trust disable/remove/grant <id> CONFIRM.
- Add variants to the order list, choose fixed or dynamic output, preview and confirm. The demo starts with items in OUT. A fixed request waits for that box. OUT2 and OUT3 are dynamic candidates. Use `order create iron_ingot 5 dynamic`, `order list`, `order show <id>` or `order cancel <id>`. Simulated whisper payloads include `get iron_ingot 5 fixed OUT`. A public request such as `!sb get "Iron Ingot" 5 dynamic` is visible to everyone. Only verified senders with a private reply channel are eligible. Deposit in a shared output never proves who collected the items.
- In Unrecognized items copy safe fields to a draft. Edit both names, category, policy and criteria. Preview the entire registry, publish or load a historical version for a new preview. Unknown variants default to read only. Protect entire materials via policy.protectedBaseIds. Never transfer the simulation key demo:item_id into real rules. Recheck and reauthorize after publication. Hot configuration changes support nonstructural simulation changes only.
- Hunger below 20 schedules eating. Dedicated food comes first. Ordinary food requires both supply.autoResupply and supply.warehouse.enabled. Set a separate allowedFoods list and minRemainingPerFood (default 64). Reserved slots are excluded. Check sources, consumption and reserves in Survival. Live survival requires a separate profile.

### Web overview and administrator checks

The overview counts all observed variants. The map orders containers by X and Z, compressing empty space and grouping floors at the same X and Z. Each button shows the actual XYZ coordinates and verification state. Do not use this schematic for navigation.

- In Blockages, filter by scope, operation, severity or circuit state. Select Resolved for past incidents. Details shows evidence, timestamps and the next step. Request verification schedules a read-only check. A permission denial requires a trusted change. Never test it with a write.
- In Unrecognized items, choose Create rule, select safe fields and enter both names, a policy and a category. Leave items without safe fields read-only. Use Add to draft and Preview matches to check affected units, conflicts and restrictions. Counts refer to items. A category change does not guarantee a transfer.
- Drafts survive language changes and automatic refreshes within the current view. Save any work you need before leaving it. Preview again if inventory or configuration changes. Publishing requires confirmation and revokes write authorization. Rolling back loads a previous version as a draft for preview and publication.

### Trusted players and orders

Administrators can search by UUID or add a player under Trusted players. New entries allow web queries only. For pickup, allow orders, an entry channel and at least one delivery mode. Fixed delivery also requires an approved output. Restricting categories without selecting any prevents pickup. Enter expiry times in UTC. Editing permissions or disabling a player revokes existing web grants and cancels or reconciles open orders. Deliver each one-time token privately.

Order details show requested, reserved, in-transit, deposited and outstanding quantities per item. A deposit in a shared container does not establish who collected it. If a task shows fewer receipts than intents, retain the records and reconcile the physical items. The page warns when live updates disconnect and refreshes after reconnection.

With Edge installed, the local test server and proxy running, and the dedicated sorting area and private profile prepared, run npm run test:paper:web. This opens containers, updates local test snapshots and checks the overview and inventory on a temporary read-only website. It grants no item write access.

## Backup, recovery and upgrade

1. Pause and reconcile cargo and cursor. Stop with Ctrl+C. Run one instance per database. Run `npm run backup`. Protect the resulting data/backup-TIME.sqlite, private configuration and previous release. Never copy just the main database of an active WAL writer. Keep account caches out of backups and Git.
2. Run `npm run restore -- data/backup-TIME.sqlite data/restored.sqlite` with a new destination. The tool validates schema 5, integrity and foreign keys, revokes web and persistent grants and preserves safety locks. The backup contains trusted identities and requires restricted access.
3. Set STORAGEBOT_DB to the new path with the original warehouse configuration. Inspect observations against physical evidence before resuming. Preserve the original. Back up before upgrading. Roll back using the matching previous database, configuration, application and lockfile. Never replay actions based on a restored database alone.
4. Local blockages allow unrelated work. Explicit denials never trigger write probes. During REVIEW inspect source, destination, transport and cursor. Preserve orders, tasks and steps. Unexplained inventory requires manual investigation. There is no general manual unlock flow yet. Interrupted simulation state cannot be reconstructed from intent alone.

## Pending real-server checks

Use observe only with server approval, a dedicated account and verified coordinates. Prepare config/local.yaml, config/orders.local.yaml and config/survival.local.yaml separately. Replace demo and simulation identifiers. Supply STORAGEBOT_CONFIG, an independent STORAGEBOT_DB, MC_HOST, MC_PORT, MC_USERNAME, MC_VERSION, MC_AUTH and a private MC_PROFILES_DIR. Use Microsoft device authorization locally. Keep STORAGEBOT_ALLOW_WRITE false. Unverified chat sources stay disabled.

The resident observer accepts 1.20.4 and 26.1. For the local 26.4.1 test server use `STORAGEBOT_MODE=observe` and `MC_VERSION=26.1` with the ViaProxy frontend. Supply real coordinates in `config/local.yaml` and use a dedicated database. Avoid concurrent sessions or sharing a database with a one-shot test. This resident workflow awaits validation. The bot can walk and open containers within the approved area. Observation mode never moves items. Observation never issues /home. Never induce death.

Administrators can start, inspect and cancel full surveys in Settings or rescan one container in Containers. Discovered containers are read-only. Double chests use their primary coordinate. Cancellation preserves existing inventory and regular polling continues. Expand the unverified containers and missing chunks for partial coverage. Sorting previews use the latest snapshots and show one-based slot numbers. The preview flags truncation at the time limit or 100 moves. It never authorizes or executes transfers.

## Local Paper 26.4.1 testing

Use Paper 26.4.1 build 73 (protocol 779) for subsequent server tests. If stopped, launch D:\Workspace\TEST\Paper-26.4.1\start.bat and wait for Done. Then launch D:\Workspace\TEST\ViaProxy-StorageBot\start-proxy.bat. ViaProxy 3.5.1 uses the bundled Java 25 and binds 127.0.0.1:25568, forwarding to 127.0.0.1:25565 with backend version 26.4.1 and authentication NONE. Keep both local.

Run npm run test:paper from this project. The dedicated offline test identity uses Mineflayer protocol 26.1. This passive probe checks spawn, loaded blocks and health and hunger for ten seconds before disconnecting. The server and proxy may record normal login events and player data. Avoid simultaneous sessions with the same identity. The standard simulation and verify commands remain offline.

### Two-barrel test

An independent fixture character prepared two ordinary barrels on the local test world. With the private config/local.yaml in place, run `npm run test:paper:scan` to inspect both barrels from the designated standing position. Opening a barrel affects the game. This command issues no item clicks. Keep the player away and the transport inventory empty. Preserve data/paper-test-2641.sqlite and its operation history.

The isolated paper-warehouse test transferred five cobblestone from a stack of 64. It does not enable general live automation. Chests, walking, player interference and mid-transfer disconnects remain unverified.

### Single chest, double chest and in-transit reconnection

Use `npm run test:paper:pair` for a read-only inspection of the second local test area. The bot walks the approved flat route, opens the single chest and both halves of the double chest, then returns home. It issues no item clicks. This requires the private config/local.pair.yaml, data/paper-pair-2641.sqlite and the same local Paper and ViaProxy services. Stay at least five blocks away from both containers. After PLAYER_ACTIVE the next inspection waits for cooldown. Never run another session with the same account concurrently.

The one-shot test left 59 and 8 cobblestone in source slots 0 and 3 and five in destination slot 0. Only a same-process reconnect after confirmed withdrawal with an empty cursor was tested. Preserve the database and do not replay withdrawal.

### Paper 26.4.1 sorting area

Run `npm run test:paper:sort` to inspect five barrels from the home position through the local ViaProxy setup. Keep the original private `config/local.sort.yaml` and `data/paper-sort-2641.sqlite`. Empty the bot’s hands and inventory, keep other players more than five blocks from the barrels, and use only one session for this account.

The final survey found empty input and overflow barrels, 1,673 cobblestone in stone storage and 4 flint in the exception barrel. The dynamically assigned logs barrel held 7 oak, 3 birch and 6 spruce logs in its first three slots. Expect `next null` if unchanged. Preserve the database and category assignment. The command only surveys the area and never replays the transfers.

### Resident transfers (P0, awaiting live validation)

Only the local Paper 26.4.1 test world is eligible. The resident checks the local ViaProxy frontend at 127.0.0.1:25568, protocol 26.1, the dedicated offline identity and serverKey `paper-26.4.1-local-25565`. See `src/adapters/paper-endpoint.ts` for the expected paths and server checks. Keep other clients and one-shot tools for this account offline.

1. Review bounds, routes, roles, rules and storage zones in `config/local.yaml`. Use a dedicated `STORAGEBOT_DB=data/resident-2641.sqlite`. Keep this database across restarts. Never switch databases to clear a fault or let multiple processes manage the same warehouse.
2. Only with explicit permission to write to the test world, set both `STORAGEBOT_MODE=live` and `STORAGEBOT_ALLOW_WRITE=true`. Wait for a complete survey in the current connection. Health and hunger must both be 20. The main inventory, hotbar, offhand and cursor must be empty except for verified freight. Check the warehouse and configuration in Settings before arming, or enter `arm <warehouseId> <configVersion>` in the interactive console.
3. Once armed, the executor handles ordinary vanilla stacks one at a time through the first main inventory slot. It sorts, assigns empty storage, routes and drains overflow, and merges stacks when autoCompact is enabled. Players take priority. If no compatible slot or alternate container is available, the bot may return freight to the original slot only after verifying the entire source against its post-withdrawal snapshot, capacity and deposit permissions. A confirmed return closes as FAILED / RETURNED. Unresolved cargo blocks further withdrawals. Automatic eating requires a survival profile.
4. `pause` and `stop` revoke access. `resume` only resumes scheduling. Default same-process reconnects require a new survey, identity and inventory checks. MANUAL requires a new grant after disconnect. The default SESSION_RECOVERY also requires a new grant after restart.
5. Admin task details include containers, one-based slots and counts of click intents and confirmations. ARM_REQUIRED means verified cargo awaits authorization. For REVIEW preserve the scene and check both containers, inventory and cursor. Request read-only reconciliation in Settings or enter `recheck`. Only an isolated transfer without outstanding click confirmations is eligible. Rechecking never arms the bot. Never replay uncertain actions, force completion or delete records.

#### Exceptions and authorization

- Player activity, unloaded chunks and blocked routes isolate the affected container. Other eligible containers remain available. Backoff and read-only inspections apply, with two consecutive successes required by default. Denials and uncertain clicks never trigger test writes.
- After manual intervention, select a resolution in the administrator task details or enter `settle <taskId> RESTORED_SOURCE CONFIRM` or `settle <taskId> RECONCILED_EXTERNALLY CONFIRM`. The second option requires the operator to account for the goods independently. Only one isolated REVIEW transfer is eligible. The request expires after 120 seconds and works with writes disabled in live mode. Account for the cursor before closing an uncertain window. Main inventory, hotbar, offhand and cursor must be empty and both containers must match across two reads. Restored source also requires the original snapshot. Success retains the ledger, closes as FAILED / MANUAL_SETTLEMENT and pauses. Resume scheduling, survey again and rearm. A failed check stays in REVIEW.
- Opting into PERSISTENT in config/recovery.yaml permits a one-use record in `~/.storagebot/grants` only on clean shutdown while armed, safe, unblocked and without outstanding transfers. The next database open consumes the record. File identity, contents, grant reference, account, configuration and a complete survey must match before resumption. A crash, rollback, database replacement, missing record or intervening database open may require a new grant. Exclude local grant records from backups and migrations.

### P1 navigation, container replacement and pickup (awaiting validation)

- The bot finds a stand with line of sight inside the approved flat route. It avoids players and hazardous floors, stops on obstruction or a stall, and replans up to five times within one movement timeout. It does not dig, place blocks or jump between levels.
- Removal, chest merging, splitting and partner changes require stable observations after debounce. Confirmed replacement retires the old instance and requires a new survey. Unloaded chunks retain prior snapshots. Actual types must match configuration. Reservations never transfer to a new instance. A same-type replacement at the same position while offline may be indistinguishable.
- Before initializing a pickup warehouse, declare dedicated `OUTPUT` containers in private `config/local.yaml`. Use `config/orders.local.example.yaml` as a reference for `config/orders.local.yaml`. Use actual labels, keep fixed and dynamic pools disjoint and use an empty array for unused pools. The example supplies no coordinates and does not activate orders. Configuration changes affect the version. Startup rejects a mismatched database. Retain existing data and reconcile open work before changes.
- Local 26.4.1 pickup requires the live authorization above. Use an administrator or personal trusted grant for Web checkout. Preview the cart before submitting. Console examples are `order create cobblestone 5 dynamic` and `order create cobblestone 5 fixed PICKUP_FIXED`. Run `order show <orderId>` for the target and quantities or `order cancel <orderId>` to cancel. Cargo is reconciled first. Deposited items stay in place.
- Busy fixed boxes wait. Dynamic selection ranks verified empty candidates by route length and label. An exclusive output claim covers all trips, packed by stack limits. Unexpected removal or insertion triggers REVIEW with no automatic replacement. DELIVERED confirms deposit only. Release requires two independent empty observations separated by at least emptyCooldownMs after cooldown. Public and whispered orders stay disabled because the offline server cannot authenticate chat senders.

## P2 resident survival (awaiting server validation)

Only the local 26.4.1 resident write environment above is supported. Create config/survival.local.yaml from the [example](config/survival.local.example.yaml). Match serverKey, warehouseId and the approved landing point. The example has no food source. List registered READ_ONLY containers in priority order under supply.sources. Check both switches, allowed foods and minimum stock before enabling ordinary storage withdrawals. Restart, survey and arm after configuration changes. Observation is passive.

Start with an empty inventory, hotbar and offhand. Select empty slot 1. Slot 9 accepts only recorded vanilla reserves or confirmed replenishments. Below 8 items the bot targets 32 without mixing origins. Hunger below 20 suspends new transfers. Keep the overhead view clear for eating. Each use requires one item removed and a hunger increase. Verified cargo permits eating from the reserve only. Hunger of 6 or less stops travel for supplies. Resolve shortages or obstruction safely.

Death revokes the grant. A previously armed session with death.autoRespawn enabled can request one respawn. Enable death.home.enabled only where permitted and verify allowed dimensions, landing and radius. The bot may issue one literal /home outside the warehouse after respawn. A clean recovery normally requires a new survey and grant. With death.resumeAfterVerifiedDeath enabled, the web arm dialog separately asks whether to resume on the same connection after verification. Food-only authorization requires verified recovery, no cargo and hunger below 20.

### Cargo recovery after death

Survival shows the finding at recovery time, quantity, inventory slot ID and unaccounted units. Slots 9–35 are main inventory protocol IDs. A single intact vanilla stack can stay put or move within those 27 slots. With writes revoked, the bot checks the connection, configuration, container generations, order, reservations, click receipts and inventory. It reads each involved container twice.

- Verified cargo requires the exact source decrease, unchanged destination and intact cargo. The original task can deposit only into the original destination slot. A changed destination stops recovery. No redirect or new withdrawal is allowed.
- Confirmed deposits and returns require matching inventory, container contents and complete receipts. Only accounting is completed. An order records confirmed placement.
- Automatic continuation requires both death.autoRespawn and death.resumeAfterVerifiedDeath plus separate consent in the web arm dialog before death. It requires a successful first full survey on the same connection, stable health, full hunger and no other blocks. Pause, disconnect or forced movement cancels this permission. The default is manual reauthorization.
- Unconfirmed clicks, missing synchronization, a nonempty cursor, splits, missing or extra items and conflicting container evidence require review. Pause and back up the database. Check tasks, orders, both containers, cursor, armor, offhand and the food slot. Preserve outstanding quantities and reservations. Never repeat uncertain clicks, clear the database, withdraw replacements or induce death.
