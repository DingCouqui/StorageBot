# StorageBot 运行与恢复

本版本用于离线验证。默认 sim 只操作本机内存中的箱子，SQLite 保存已确认快照和意图。模拟网站显示最近观测。只读实服适配仍在开发，不能用于生产托管。完整差距见 [PROGRESS.md](PROGRESS.md)。

## 安装与启动

在项目根使用 Node.js 24 和 npm 11。锁文件固定 Mineflayer 4.39.1、better-sqlite3 13.2.0 等版本。首次安装需要 npm 官方源。项目 .npmrc 禁用依赖安装脚本，使用驱动自带的 Windows、Linux x64/arm64 原生预编译文件，避免 npm 11 在 ci 时额外调用 node-gyp。缺少适合本机 ABI 的预编译包时，Windows 安装 Python 3 与 Visual Studio Build Tools 的 C++ 桌面开发组件，Linux 安装 Python 3、make、g++，然后在审核驱动后单独运行该依赖的 build-release。不要跨平台复制 node_modules。

```sh
python tools/check_contract.py
npm ci
npm run check:config -- --lang zh-CN
npm run db:migrate
npm run verify
npm run demo
npm run demo:custom
npm run demo:recovery
npm run demo:orders
npm run demo:survival
npm start
```

Linux 上 Python 命令也可用 python3。verify 包含构建与五个演示。单独构建用 npm run build。npm run dev 先构建前端再以 tsx 启动。浏览器实测可选 npm run test:browser，需要已安装 Edge（Windows）或 Chrome（Linux）和刚构建的 dist。不要向程序传入密码。

保持无 .env 即可本机模拟。按需先检查私有文件是否存在。PowerShell 使用 `if (!(Test-Path .env)) { Copy-Item .env.example .env }`，Linux 用 `cp -n .env.example .env`。默认地址 http://127.0.0.1:3100，仅支持回环地址。Windows 用 `Invoke-RestMethod http://127.0.0.1:3100/api/v1/status`，Linux 用 `curl -fsS http://127.0.0.1:3100/api/v1/status`。区分 mode、health、armed、latch 和覆盖量。没有事件时网页定期重读。日志输出到本地终端，运行方应限制读权限并轮换保留 14 天。

## 操作

- 网页右上切换语言。按中英文、注册名、短名检索库存。查看变体和位置时点物品，查看槽位时点容器详情。可用量仅含可取的已核验存储，扣掉预留。SUPPLY、输出、异常和在途货物不计入可用量。
- 默认没有管理令牌。需要管理时，通过私有环境提供随机的 STORAGEBOT_ADMIN_TOKEN，重启后在本机网页输入。只在内存使用。命令行帮助用 `npm start -- --help --lang zh-CN`。暂停和紧急停止会撤销授权，恢复不会自动 arm。模拟盘点后可在设置页确认或输入 `arm <warehouseId> <configVersion>`。observe 拒绝写入授权，受限的 live 路径见下文。
- 名单页编辑 JSON，填可核验 UUID、有效期 expires（UTC 毫秒或 null）、channels、actions、modes、fixedLabels、maxUnits。保存后单独签发短期个人令牌，通过可信私密渠道交付。修改名单使旧授权失效。个人令牌不得代替管理员令牌。控制台支持 trust list、trust add <JSON> CONFIRM、trust update <id> <JSON> CONFIRM、trust disable/remove/grant <id> CONFIRM。
- 下单时加入清单，选择固定或动态箱，预览再确认。模拟初始 OUT 已有铁锭，会等待。动态池为 OUT2、OUT3。控制台用 `order create iron_ingot 5 dynamic`、`order list`、`order show <id>`、`order cancel <id>`。模拟私聊支持“取出 铁锭 5 fixed OUT”，公共入口示例为 `!sb get "Iron Ingot" 5 dynamic`。公共请求本身可见。只有已验证身份及私密回执可用时才受理。共享箱只能确认投放，无法证明谁领取。
- 未知物品页可复制安全字段到草稿，编辑名称、策略和分类，预览整份规则、发布或载入历史重新预览。默认未知只读。受保护材质用 policy.protectedBaseIds。模拟可信键 demo:item_id 不可迁至实服。修改规则后复核并重新授权。配置热更新只支持模拟中的非结构变更。
- 饥饿条低于 20 安排进食。专箱优先。普通仓库需 supply.autoResupply 与 supply.warehouse.enabled 双开，独立 allowedFoods，按每种原版物品保留 minRemainingPerFood，默认 64，预留槽不参与取用。生存面板显示来源、消费、储备。常驻模式按下文单独授权。

## 备份、恢复、升级

1. 暂停，核实无在途、无游标，Ctrl+C 停机。单库单进程。不要复制运行中的 SQLite 主文件。用 `npm run backup` 生成 data/backup-时间.sqlite。妥善保管数据库、私有配置和旧版应用，勿将登录缓存放入备份或 Git。
2. 用 `npm run restore -- data/backup-时间.sqlite data/restored.sqlite` 恢复到不存在的新路径。工具核验 v5、integrity_check、foreign_key_check，撤销 Web 授权与持久写授权，保留人工锁。备份内容含名单与库存，需要限制访问。
3. 将 STORAGEBOT_DB 指向恢复副本，使用同一仓库配置，先核验快照及实物。保留原库。版本变更先备份再迁移，回滚使用对应旧锁文件、配置和旧库副本。禁止用数据库回滚重发已发出的动作。
4. 局部故障时其他可用箱仍可处理，明确拒绝不试写。REVIEW 下仅查看缓存，核实源、目标、运输槽和游标，保留任务、订单、确认步骤。未解释差异不强制销账。当前版本无通用人工解锁流程，需维护者处理。断电重启无法从模拟快照推断未确认实物。

## 联机待验

仅在服规明确允许、账号专用、仓库参数齐全时考虑 observe。分别创建 config/local.yaml、config/orders.local.yaml、config/survival.local.yaml。不要沿用 demo 或 simulation。设置独立数据库、STORAGEBOT_CONFIG、MC_HOST、MC_PORT、MC_USERNAME、MC_VERSION、MC_AUTH 和受限的 MC_PROFILES_DIR。Microsoft 设备授权仅本机交互。未验证的离线身份不接收聊天请求。STORAGEBOT_ALLOW_WRITE 保持 false。

常驻只读程序接受 1.20.4 和 26.1。连接本机 26.4.1 测试服时，用 `STORAGEBOT_MODE=observe` 和 `MC_VERSION=26.1` 连接 ViaProxy 前端。使用独立的 `config/local.yaml`、真实坐标和专用数据库。不要复用专项测试的库或同时登录同一账号。此常驻流程尚待验证。机器人会在允许区域行走、开箱，默认不搬运。观察模式禁用 /home，禁止主动制造死亡。

管理员可在设置页发起、查看和取消全仓盘点，在容器列表复查单箱。未登记的箱桶以只读角色出现，双箱以主坐标显示。取消不会删除已有库存，常规轮询仍会继续。部分完成时展开未核验容器和缺失区块查看原因。整理预览根据最近快照计算，按从 1 开始的格号显示，最多列出 100 步，达到计算时限会提示截断。预览不会授权或执行搬运。

## 本机 Paper 26.4.1 测试

后续联机测试统一以 Paper 26.4.1 #73（协议 779）为后端。只在服务尚未运行时按以下顺序启动。

1. 运行 `D:\Workspace\TEST\Paper-26.4.1\start.bat`，等待 Done。后端仅监听 127.0.0.1:25565。
2. 运行 `D:\Workspace\TEST\ViaProxy-StorageBot\start-proxy.bat`。ViaProxy 3.5.1 使用测试服自带 Java 25，在 127.0.0.1:25568 接收客户端，固定转发至 127.0.0.1:25565，目标版本 26.4.1，认证 NONE。不要开放公网。
3. 在项目根运行 `npm run test:paper`。使用专用离线身份，通过 Mineflayer 26.1 协议登录代理，验证后端版本、出生、区块和生命饥饿采样，稳定 10 秒后退出。测试服及代理本身会留下正常的连接记录，测试服会保存玩家数据。不要与同名在线会话同时运行。

此命令是独立被动测试，不会进入仓库执行器。npm start 和 verify 保持离线默认值。仓库坐标、允许通道和容器角色须明确配置，不得以演示世界代替。

### 双木桶实测

本机已用独立布置角色在测试世界准备两只普通木桶。使用 `npm run test:paper:scan` 可让机器人原地开桶复核，需保留本机 config/local.yaml 和对应服务器。此命令不搬动物品。普通开箱会产生游戏事件。若站位改变、附近有人或背包不空，请先核对现场。运行期数据保存在 data/paper-test-2641.sqlite。请勿删除任务流水来重放测试。

专用 paper-warehouse 入口已完成一次 64 取 5 的低价值实测，授权仅限此次操作，通用实服写入仍禁用。该结果不覆盖普通箱、双箱、导航、玩家竞争和搬运途中断线。

### 单箱至双箱与在途重连

使用 `npm run test:paper:pair` 复查本机第二测试区。它会在批准的平地通道内步行、打开单箱和双箱两侧、读取库存并返回待命点，不发起物品点击。需要本地 config/local.pair.yaml、独立的 data/paper-pair-2641.sqlite 和上文同一套 Paper 与 ViaProxy。若提示 PLAYER_ACTIVE，请离开测试箱周围 5 格，下一次运行核验无人后会等待冷却。此命令不要和其他使用同一账号的进程并行运行。

单次搬运已结束，保留源箱第 1 格 59 和第 4 格 8，双箱第 1 格 5。专用重连测试仅覆盖同进程、取出已确认且游标清空的时点。禁止删除流水或修改库来重复取货。

### Paper 26.4.1 分类测试区

通过 ViaProxy 连接本机测试服后，运行 `npm run test:paper:sort` 可在待命点只读复查 5 个木桶。需要原有的私有配置 `config/local.sort.yaml` 和数据库 `data/paper-sort-2641.sqlite`。请保持机器人背包和双手为空，其他角色离开木桶周围 5 格，同一账号只运行一个进程。

测试结束时，输入桶与溢出桶为空，石料桶有 1,673 个圆石，异常桶有 4 个燧石。动态绑定为 logs 的木材桶前 3 格依次有橡木原木 7、白桦原木 3、云杉原木 6。若现场未变，输出应为 `next null`。保留原库和分类绑定。此命令只做盘点，不重复搬运。

### P0 常驻搬运（开发中，尚未联机验证）

仅限本机 Paper 26.4.1 测试存档。常驻进程只接受已核对的本机 ViaProxy 前端 127.0.0.1:25568、26.1 协议、项目指定的离线测试身份和 serverKey `paper-26.4.1-local-25565`。保留测试服目录和代理设置，参见 `src/adapters/paper-endpoint.ts`。请勿与专项脚本或同账号客户端同时运行。

1. 先核对 `config/local.yaml` 的边界、通道、角色、分类和储存区。指定专用 `STORAGEBOT_DB=data/resident-2641.sqlite`。这份库需要长期保留，不要复用专项库、通过换库清除故障或把同一仓库交给多个进程。
2. 只有明确允许测试服写入时才同时设置 `STORAGEBOT_MODE=live` 和 `STORAGEBOT_ALLOW_WRITE=true`。启动后仍须在本次连接完成全仓盘点，确认生命、饥饿均为 20，主背包、快捷栏、副手与游标为空，或已核实唯一在途货物。在设置页核对仓库和配置版本后授权，也可在交互终端输入 `arm <warehouseId> <configVersion>`。
3. 授权持续生效，执行器每次处理一组普通原版物品，使用主背包首格。支持分类、动态空箱、溢出和归位，按 autoCompact 开关补堆。玩家优先。目标被占用后先改选兼容槽或备用箱。无兼容位置时，只有源箱仍与取出后完全一致、原槽能容纳货物且允许存回，才退回原位。确认后任务按 FAILED / RETURNED 结束。无法核实则保留在途责任，不再取货。饥饿或生命不足时需先恢复，自动进食需单独配置。
4. `pause` 或 `stop` 撤权。`resume` 仅恢复调度。默认同进程短线重连需重新完成盘点、身份与实物核对。MANUAL 在断线后需要重新授权。默认 SESSION_RECOVERY 在重启后也需要重新授权。
5. 任务详情显示容器、从 1 开始的格号、点击意图数和确认数。ARM_REQUIRED 表示已核验在途且等待授权。REVIEW 时先保留现场，核对源、目标、背包与游标。管理员可选择复核或输入 `recheck` 请求只读核对。只接受孤立且没有未确认点击的搬运任务，复核本身不会授权。未确认点击、未知游标或数量不符时禁止重放、强制完成或删除流水。

#### 例外处理与重新授权

- 玩家占用、未加载区块和无法通行的容器会暂时隔离。退避期间继续处理其他合格容器。到期后用只读盘点复核，默认连续成功两次解除。权限拒绝和未知点击不会触发试写。
- 如已在游戏内手动处理物品，可在管理员的任务详情中选择处置说明，或输入 `settle <任务ID> RESTORED_SOURCE CONFIRM`（恢复原箱）或 `settle <任务ID> RECONCILED_EXTERNALLY CONFIRM`（另行核清）。后者需要操作员自行确认物品去向。只接受唯一一笔 REVIEW 搬运，申请有效期 120 秒，可在 live 且禁止写入时办理。关闭未决窗口前先人工核清游标。复核要求背包、快捷栏、副手与游标清空，源和目标两轮读取一致。恢复原箱还要求源箱等于搬运前的完整快照。成功后保留原始点击证据，按 FAILED / MANUAL_SETTLEMENT 结案并转 PAUSE，需恢复调度、完整盘点及重新授权。复核失败仍为 REVIEW。
- 明确在 config/recovery.yaml 选用 PERSISTENT 后，只有已授权、无阻断、无未结搬运且状态安全时正常停机，才在当前用户的 `~/.storagebot/grants` 保存一次性记录。下次打开库时消费，校验原库文件身份、内容、授权引用、账号和配置，再经过完整盘点才允许恢复。崩溃、库回滚或替换、记录缺失及中间开库均可能要求重新授权。不要备份或迁移本机授权记录。

### P1 导航、容器换代与取货（开发中）

- 机器人在允许的同层通道内寻找可直视容器的站位，避开玩家及危险地面。遇到堵路、卡住或站位失效会停步重算，最多尝试 5 次，共用移动超时。没有安全路线时停止接近，不挖放方块，不跨层跳跃。
- 拆除、单双箱转换或另一半变化须经连续观测和防抖。已加载时确认的拆建会使旧实例退休，新实例需重新盘点。未加载保留原快照。实际类型必须符合配置，旧预留不转移。离线期间在同位置换成完全相同的容器，普通客户端可能无法辨别。
- 在首次建立取货仓库前，在私有 `config/local.yaml` 中将专用箱声明为 `OUTPUT`，再参考 `config/orders.local.example.yaml` 编写 `config/orders.local.yaml`。固定与动态标签分开，按实际箱名填写，未用的池填空数组。示例不包含坐标，也不自动启用。配置变化会改变版本，原库版本不匹配时会拒绝启动。保留原库并先核清所有未结任务。
- 本机 26.4.1 仅在完成上文 live 授权后执行取货。Web 使用管理员或可信玩家个人授权，购物车预览后提交。控制台示例为 `order create cobblestone 5 dynamic` 或 `order create cobblestone 5 fixed PICKUP_FIXED`，再用 `order show <订单ID>` 查询输出箱和已投放数量。使用 `order cancel <订单ID>` 请求取消。在途物品先核对，已经投放的物品不会自动取回。
- 固定箱被占则等待。动态箱从已核验空箱中按可达路径长度与标签选择。订单独占输出箱，按堆叠上限分批投放。提前拿走或放入异物会触发 REVIEW，禁止按差额补发。DELIVERED 表示已投放，不能证明谁领取。冷却结束后须两次独立验空且相隔至少 emptyCooldownMs 才释放。离线身份无法证明聊天来源，公共聊天与私聊入口保持关闭。

## P2 常驻生存管理（待联机验证）

仅适用于上文的本机 26.4.1 常驻写入环境。参照 [示例](config/survival.local.example.yaml) 创建 config/survival.local.yaml，核对 serverKey、warehouseId 和仓内落点。示例未指定食物来源。把已登记的 READ_ONLY 容器标签按优先级填入 supply.sources。如需普通仓补给，单独核对双开关、白名单和留存量。配置变更后重启、全扫并重新授权。观察模式只监测。

首次启动请清空背包、副手和快捷栏，选中空的第 1 格。第 9 格只接受可核对的历史储备或补给任务装入的原版食物。低于 8 件开始补至 32 件。来源不同不混堆。饥饿条低于 20 时暂停新搬运，停步朝上进食，保持上方无遮挡。每次确认减少一件且饥饿条上升。已有核实的在途物品时只用现有储备。饥饿条不高于 6 时不走动补给。请先由操作方安全处理缺粮或遮挡。

死亡立即撤权。仅先前已授权且 death.autoRespawn 开启时允许请求一次重生。仅在服规明确许可时开启 death.home.enabled 并核对允许维度、落点与半径。只在本次重生后仓外发送一次固定 /home。默认核验通过仍须全扫后重新授权。若开启 death.resumeAfterVerifiedDeath，在网页授权时还会单独询问是否允许同连接核验通过后复工。仅进食授权限已核验、无在途且未满饱食度时使用。

### 死亡后的在途核对与续搬

在生存管理查看本次核对结果、件数、背包槽位编号和待核对件数。槽位 9–35 是主背包的协议编号。仅支持同一组原版货物完整保留或整组换到这 27 格中的另一格。核验时仍保持撤权，核对连接、配置、容器代次、订单、预留、已确认点击和背包，并对涉及的箱子各复读两轮。

- 在途已核实。源箱已扣、目标箱未增、货物完整。沿用原任务，仅允许向原目标槽存入。若玩家改动目标，不改投其他箱，也不再次取货。
- 已确认存入或退回。箱内实物、背包和完整回执一致时仅补记一次。订单只按确认投放更新。
- 自动续搬需要开启 death.autoRespawn 和 death.resumeAfterVerifiedDeath，并在死亡前的网页授权中另行同意。仅限同连接首次全仓复扫通过、生命稳定、饥饿条满且无其他阻断。暂停、断线或强制移动取消此次许可。默认等管理员重新授权。
- 未确认的点击、缺少同步、游标有物、拆分、缺失、额外物品或箱内证据冲突进入 REVIEW。暂停并备份数据库，核对任务、订单、源箱、目标箱、游标、装备、副手与食物槽。保留未确认记录和预留，不要重发点击、清库或重复取货补差。不要主动制造死亡。
