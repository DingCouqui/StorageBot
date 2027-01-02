# StorageBot

## 2027-01-02 · Paper 26.4.1 生存与玩家干预复验

- 上轮修复已推送 2b663f4。备份离线测试角色后切换到生存模式。和平难度跑跳未触发饥饿，用户改场地后在世界存档确认 hard。未制造伤害或死亡。
- 第二客户端在取出 6 个深色橡木原木后占用目标第 6 格，放入 2 个红树原木。机器人经过 PLAYER_ACTIVE、COOLDOWN 和只读复查，无需重启即将货物存入第 7 格，保留第 6 格。该场景由测试脚本协调两个客户端，未覆盖点击发出至回包间的抢占。
- 两次真实 EAT 回执。首次离线设置受控起点 food=18、饱和度 0，登录盘点授权后 18→20，面包 32→31。第二次在围栏内用测试客户端疾跑，饱和度 6→0，food 自然降至 19，回仓后重新启动常驻执行器，盘点授权后 19→20，面包 31→30。未验证长期连续运行。
- 独立普通仓配置及 data/combo/data/ordinary.sqlite。临时将 31 个储备面包移入原有 8 个面包的桶，另加 32 个，启用普通仓补给，仅允许面包，最低留存 64。RESTOCK 记录 WAREHOUSE 实收 7，复读 1+31+32=64，低储备告警 SUPPLY_LOW。实物与测试配置已恢复为专用补给，额外的 32 个面包由布置角色收回。
- 主测试库 data/combo/data/run3.sqlite 累计搬运点击 118/118 确认，未结预留与阻断为 0，完整性与外键正常。独立登录实读 10 桶各槽与数据库一致。StorageBot 生存模式、生命 20、food 20、背包仅第 9 快捷格 30 个面包，FOOD 余 8。测试后机器人下线。测试脚本和本地配置仅存于忽略的 data 目录。未验证自然死亡后的重生、返回和续搬。

## 2027-01-02 · 本机 Paper 26.4.1 常驻综合测试

- 使用现有回环 ViaProxy 26.1 前端，独立测试库和配置在忽略目录 data/combo。原有 5 个分类桶和 2 个只读桶，另用独立创造角色在主世界 (3,-60,4)、(5,-60,4)、(7,-60,4) 分别布置专用补给、固定输出、动态输出桶。测试脚本调用真实 Observer、Resident、App 和订单服务，完整扫描后显式授权。未用管理员指令。
- 起初射线命中木桶但因 vec3 多副本被误判不可达，改为按坐标核对。第二轮在狭窄步行区边缘中止，增加接近目标时减速，在已确认畅通的 x=3–7、z=1–3 区域完成 10/10 扫描。原窄边界尚未单独复验。
- 专用补给 40→8，快捷栏 0→32。输入 64 圆石补 55 至石料桶并溢出 9，12 橡木原木动态分配，5 燧石进异常桶。新库未绑定的同区原木 7+3+6 曾被多余地移出后全部归位。修改规划器保留同区物品，不推断类别，已加离线回归。
- 动态输出订单橡木原木 4 件，固定输出订单云杉原木 3 件。后者在 5 次取出点击全部确认、窗口关闭、背包实有 3 件后断开。原库重启、盘点和重新授权后仅增加 2 次存入点击，两个订单均为 DELIVERED。第二个客户端独立开箱实读 4 和 3。未模拟点击未确认时的强杀。
- 玩家干预。取出 8 个丛林原木后第二客户端向原目标第 4 格放入 2 个金合欢原木。触发 PLAYER_ACTIVE 和 COOLDOWN，10 个容器同时受阻，首轮在等待复查时到达测试时限。调整探测排序，优先在途两端。保留原库重启后两轮 PARTIAL 期间未写入，全部阻断解除、10/10 全扫与重新授权后存入第 5 格，玩家物品原位，累计只增加 4 次搬运点击。未覆盖单次点击发出至回包间的抢占。
- 最终 13 笔搬运 COMPLETED，transfer_steps 114/114 已确认，另有独立补给 1 笔。预留、未结阻断均为 0，integrity_check ok，foreign_key_check 无异常。独立重登开箱比对全部 10 桶每个槽的物品及数量，与 SQLite 一致。StorageBot 为创造模式，背包只有协议槽 44 的 32 个面包。测试数据库 data/combo/data/run3.sqlite。原配置及常驻服务未启用本测试配置。
- npm run verify 通过，单元 10、集成 27、端到端 5，含构建及五组演示。真实客户端改箱由第二个普通连接执行，非真人手动。未主动制造死亡，实际进食、死亡恢复、长时间稳定性和复杂地形尚未验收。

## P2 · 死亡后在途核对与续搬

- src/adapters/death.ts、mineflayer.ts、resident.ts、paper-click.ts 在撤权状态按原任务核对回执、背包、容器代次和两轮开箱结果。原版单堆可在背包 9–35 号槽重新定位。确认存入或退回时只结账。在途仅按原槽续存，订单沿用原预留。自动复工需提前单独同意、同连接首次全扫通过，默认关闭。
- src/api.ts、web/src/App.vue、locales 与双语手册补充核对结果、槽位和待核对数量。部分点击、物品拆分、证据缺失或有冲突时保留人工复核，不重复取货。
- 复现构建用 npm run build。用户要求测试后置，未运行测试、演示或联机。26.4.1 待核验自然死亡、整组换槽、已送达补记、在途续存、玩家插手和中断撤权。严禁主动制造死亡。

## P2 · 常驻进食、补给与死亡恢复

- 已先推送 P1 c037266 并核对远端 master。按用户要求暂缓测试、演示和实服操作。仅执行 npm run build（TypeScript 和 Vite），构建通过。
- src/adapters/resident.ts、paper-click.ts、mineflayer.ts 和 src/survival/index.ts 接入独立的快捷栏食物槽、逐件确认、专箱优先、可选普通库存最低留存、RESTOCK 预留与重开复核。无确认不重试。
- src/adapters/death.ts 逐次留存现场，撤权后按配置单次重生和可选固定 /home，复读位置与背包。src/api.ts、web/src/App.vue、locales 和双语手册增加状态与授权说明。config/survival.local.example.yaml 不影响当前运行配置。
- 仍待在 26.4.1 验证回包、玩家干预、断线与自然发生的死亡。缺粮且饥饿条不高于 6 时只允许原地使用已核验储备。死亡时未结搬运、换槽、证据不足与未确认生存动作保留人工复核，尚无自动销账或续搬。不得主动制造死亡。

## P1 · 同层绕障、容器换代与实服取货

- 按用户要求先推送 P0 第二轮 7c51e74 并核对远端 master。本轮只执行 npm run build 构建，不跑测试、演示或联机，不改实际仓库配置。
- src/adapters/navigation.ts 在原有同层四邻接寻路上增加站位视线、玩家避让、停滞检测、有界重算。src/adapters/topology.ts 区分卸载、临时不匹配与稳定拆建。新代不沿用旧槽位、动态分类和预留。存在未结责任时保留记录并停写。未覆盖楼梯、跳跃、多层路径和离线同型替换。
- src/adapters/delivery.ts、resident.ts 与 src/requests/index.ts 连接 Web 和控制台订单到常驻执行器。仅专用 OUTPUT、普通可移动原版物品。支持固定箱等待、动态路径排序、按堆叠分格、多趟、每次点击前检查订单和权限、撤销与在途退回、最终开箱确认、两次验空释放。SQLite 订单分配关联搬运任务，按已核对的数量结算。异常变化转 REVIEW，不按差额补发。
- src/api.ts、src/main.ts、web/src/App.vue 提供投放通知和控制台输出箱查询。示例 config/orders.local.example.yaml 不会自动启用。当前私有配置没有 OUTPUT 和 orders.local.yaml，未开启取货。测试服离线身份不可核实，聊天下单保持禁用。尚未验收这些路径，历史专项搬运测试不等同订单投放验证。

## P0 常驻搬运与异常恢复 · 第二轮开发

- 仅构建，未运行测试或连接 Minecraft。第一轮提交 1a75907 已推送至 origin/master。
- src/adapters/resident.ts 与 paper-click.ts 增加 RETURN 点击和独立复核。目标满且备用箱不可用时，按来源原槽、整箱、运输物和预留核对后退回。只有完整回执、重新开箱和空背包一致才按 FAILED / RETURNED 释放预留。未确认步骤保留在途。
- 管理员可从网页或控制台请求人工结案。保持 REVIEW 只读处理，核对身份与两遍库存后按 FAILED / MANUAL_SETTLEMENT 结案并暂停。保留历史意图和确认。人工说明限两种固定选项，不收集自由文本。
- src/live-grant.ts 与 Store 增加 PERSISTENT 正常停机的一次性授权记录。数据库内容和文件身份、独立本机记录、绑定和完整盘点均须匹配。崩溃不恢复写入许可。默认策略仍为 SESSION_RECOVERY。
- 玩家占用、区块未加载、路径不通按容器隔离，按配置退避、只读核验、连续成功解除。拒绝和未知结果不允许试写。范围限本机测试环境，部署与恢复说明见两份 README。

## 第一轮实现记录

- 仅完成代码实现及 npm run build 构建。根据用户要求，未运行任何测试、演示或联机验证。历史专项实测不代表本轮常驻执行器通过。
- src/adapters/resident.ts、mineflayer.ts、paper-click.ts 共用常驻观察器的移动和开窗流程。仅允许核验后的本机 26.4.1 和指定 ViaProxy / 26.1 组合。live、允许写入、专用库、当前连接的完整盘点、明确授权均须满足。支持普通原版物品分类、动态绑定、溢出归位及按配置补堆。新增常驻账号互斥锁。
- 任务及来源、目标快照落库，预留按固定顺序取得并续租。逐次持久化意图和整窗确认，重开核对源减、目标增、运输槽与游标。改箱时优先重选槽，再复核符合分类策略的备用箱。无容量则保留在途等待。玩家附近冷却，未确认点击转 REVIEW。
- 同进程断线需重新核对身份、盘点和现场。重启后只读核对，完整取出证据和实际货物一致时等待重新授权，仅续存。完整存入证据且实际库存一致时可补记完成。管理员可看脱敏步骤统计、请求复核，不能强制成功。详见双语 README 的 P0 小节。
- 仍需开发更广泛的局部故障探测、通用服务器和插件物品写入、真实生存补给。当前生命或饥饿不足 20 时不搬运。

## 当前开发状态 · 常驻仓库

本轮按用户要求优先开发，暂缓测试。已完成 TypeScript 与网页构建，未运行测试套件、演示或联机验证。下方历史专项实测记录仅适用于各自的测试入口。

- 常驻观察器增加 26.1 前端协议选项，对应本机 ViaProxy 到 26.4.1。默认仍为 sim。src/adapters/mineflayer.ts、src/adapters/survey.ts 负责分区块只读发现、手动与定时盘点、单箱复查、取消及覆盖记录。未配置箱桶持久化为 READ_ONLY，双箱两半关联同一实例。未加载、无法到达或未核验均保留旧快照。轮询按输入、最近变化及普通容器区分，冷却期间不开箱。
- src/api.ts、web/src/App.vue、locales/ 接入管理员盘点控制和进度。src/world.ts 在槽位副本上推算整理步骤，显示动态分配、分类、溢出、归位、异常分流和按配置合并。预览不修改快照或授予写权限。构建命令 npm run build。使用方法见两份 README 的常驻只读章节。

### 待实现功能，按依赖顺序

1. 常驻写入与异常恢复的剩余范围见顶部 P0 小节。
2. 导航和拓扑。进一步处理复杂地形和已占用输出箱被拆除后的人工核对。
3. 取货。可信游戏身份接入私聊及公共聊天、歧义选择、通知重试和更全面的异常订单处置。
4. 生存。实服安全进食和补给、死亡前后逐槽核对、重生与允许范围内的返回、订单和在途物品对账。死亡当前会停止动作。
5. 自定义物品和管理。真实插件组件的识别基线、规则变更后的全量复核、配置热更新、历史与身份脱敏、双语细节。A01–A100 全量验收另行安排。

## 历史记录

开发记录 · M0 启动 · Node 24.18 npm 11.16 · python tools/check_contract.py PASS (设计基线)
M0 · src/config.ts src/store.ts · node --import tsx 临时库完成 001–005，读取 demo revision 0。M1 开始。
M1 · src/items src/space.ts src/world.ts src/recovery.ts · tsc --noEmit 通过。M2 · npm run demo 5 次，二次 0，OUT 5，inTransit 0。demo:custom 2 次，13 材质样例。
M2 · src/cases.ts src/foodCases.ts src/requests src/survival · npm run demo:orders 6、demo:recovery 6、demo:survival 13+7 通过。模拟补充 OUT2 OUT3 FOOD-01 tickets，不改基线。
M3/M4 · src/adapters/mineflayer.ts · tsc --noEmit；npm run test:unit 3 通过（A01/A06/A10/A13/A28 子项，合成窗口）。联机待验，未签发写能力；精确点击仅离线验证。
M5 · src/api.ts src/main.ts web locales · npm run build 通过，首轮 test:e2e 4 通过，node tools/browser.mjs 本机 Edge 英文首访、中文检索、切换重开、管理员登录、预览交付通过。
M6 · README.zh-CN.md、README.en-US.md、.github/workflows/verify.yml、tools/browser.mjs。Windows 实测 npm run db:migrate、npm run backup、npm run restore -- data/backup-1798773481053.sqlite data/restore-check.sqlite。新路径 v5 完整性和外键检查通过。集成测试另重开非空备份并核对 56 个铁锭。Linux 与远程 CI 未运行。

## 验收索引与边界

下表按 DESIGN 编号定位相关的可运行断言，列出主要缺口。多条要求共用一个测试，编号范围不表示整组通过。全套 A01–A100 尚未完成。可用 npm run test:unit、npm run test:integration、npm run test:e2e、npm run test:browser 分层复现。

| 范围 | 证据 | 仍需补验或开发 |
|---|---|---|
| A01–A04 | tests/unit/model.test.ts、tests/integration/warehouse.test.ts 校验配置、四向配对、卸载保留、代替换、BFS | 自动发现未登记箱及重建、跨区块覆盖、实际碰撞和玩家推离 |
| A05–A10 | tests/unit/model.test.ts、tests/unit/protocol.test.ts、tests/integration/warehouse.test.ts 变体、容量、玩家竞态、过期、指定槽 64 取 5 | 实服轮询、27 槽全满及装备映射、传送中断 |
| A11–A16 | tests/integration/warehouse.test.ts、tests/e2e/api.test.ts 源替换、四处断点重开、保留预留、整窗确认、取消盘点、Socket 和鉴权 | 逐点击进程崩溃矩阵、部分存入、磁盘故障、Socket 丢包和重新订阅 |
| A17–A20 | src/demo.ts、tests/integration/warehouse.test.ts、tests/unit/model.test.ts 逐槽、固定种子 100 组守恒、暂停和巡检、公平队列 | 热变更和所有旧回调组合、实服动作租约续期 |
| A21–A25 | tools/browser.mjs、tests/unit/model.test.ts、tests/e2e/api.test.ts、npm run check:config -- --lang en-US；213 个键 | 存储禁用、全量游戏词表、部分原始枚举及 JSON 详情、并发语言切换 |
| A26–A32 | src/demo.ts、tests/unit/model.test.ts、tests/unit/protocol.test.ts 纸张和 13 个跨材质样例、类型保留、保护项 | 插件实际组件基线、全字段隐私验证、IGNORE/压缩全入口组合 |
| A33–A35 | tests/e2e/api.test.ts、tests/integration/warehouse.test.ts、tools/check_contract.py 过期预览、规则撤权、迁移和重开 | 回滚并发与升级后重判矩阵 |
| A36–A40 | src/cases.ts、tests/unit/model.test.ts、tests/integration/warehouse.test.ts 作用域、绕行、双证据重排 | 真实障碍拓扑驱动恢复和持久能力表联动 |
| A41–A45 | tests/integration/warehouse.test.ts、tests/unit/protocol.test.ts 确认异常、三方核对、备用箱、归还、拒绝、GUI | 实服服务器回滚、跨重启自动只存与人工结案流程 |
| A46–A55 | src/cases.ts、tests/integration/warehouse.test.ts 冷却、组合阻断、往返、旧探测、模拟授权、停止、退避、保留在途 | 进程外授权防回滚、预算压力、磁盘写失败、全范围自动唤醒。恢复演示的 restart 重建安全控制器，独立集成测试负责真正重开文件 |
| A56–A64 | src/cases.ts、tests/integration/warehouse.test.ts、tests/e2e/api.test.ts 四入口、私密回执、授权吊销、越权、去重、数量 | 实服聊天身份和回执关闭，歧义候选交互、限时预览待完善 |
| A65–A75 | 同上及 tools/browser.mjs。争抢、占用、交付中变化、部分取消、两次验空、限额 | 精确撤权时机、多趟中途重启、通知重试、身份定期脱敏和合法堆叠最小箱位优化 |
| A76–A83 | src/foodCases.ts、tests/integration/warehouse.test.ts 逐件进食、阈值、补给、游标、异常确认、低血停工 | 主动避险、实际进食确认和恢复时序 |
| A84–A95 | src/foodCases.ts、tests/integration/warehouse.test.ts、tests/e2e/api.test.ts 重复死亡事件、逐次货物缺口、模拟落点、撤权、食物限定、面板数据 | 真实重生、全装备及多槽证据、断线重复事件、现场稳定计时、死亡专用许可与订单对账 |
| A96–A100 | src/foodCases.ts、tests/integration/warehouse.test.ts 独立普通库存、多槽与特殊物品、20 预留后最多 16、专箱优先、点击前变化 | 在真实补给动作期间崩溃及后续核对 |

## 部署判断

- M0–M2 可离线运行，M3/M4 部分实现，M5 本地模拟服务可用，M6 有本机证据。实服联机待验。未提供服务器、版本、账号和允许坐标，未尝试连接。Mineflayer 4.39.1 只启用 1.20.4 观察候选，使用平地四邻接和受限短段控制。未启用自动挖放、真实物品点击、聊天订单、重生或 /home。真实写入版本列表为空。精确窗口接口的测试使用合成回包，不证明任何实服版本可写。
- 单箱限制下其他可用区域仍可盘点和模拟处理。全局 REVIEW 保留缓存与证据。主场景没有未确认物品。故障演示中被拒收的 8 件保持在途。死亡丢失示例中 5 件或部分 3 件去向未明，分别保留 REVIEW。所有夹具使用独立临时库。
- 使用原始 001–005，不修改验收期望。Drizzle 仅映射仓库元数据，其他写入由参数化 SQL 完成。网页仅本机，未做远程部署。模拟盘点与规则热更新仍不适用于生产。真实仓库基本配置变更需额外迁移流程。无完整日志滚动和生产指标。
- npm 11.16 首次 ci 因原生模块误触发 node-gyp 且缺 Visual Studio 失败。已确认 better-sqlite3 包含预编译驱动并声明 gypfile=false，项目 .npmrc 使用 ignore-scripts=true。Node 24.18 本机重装并开库成功。

## 最终本机复验

- python tools/check_contract.py 通过。npm ci 安装 316 个依赖包，审计 317 个包，0 项报告。此前 uuid 的间接依赖产生 6 条中等级别报告，使用 overrides 锁定 11.1.1，保留 Mineflayer 4.39.1。已检查两个上游实际使用的 v4 导入和生成，未联机认证。
- npm run verify 退出 0。TypeScript strict、Biome 指定三条规则、9 单元 + 26 集成 + 5 端到端、前后端构建与五个模拟演示均通过。另跑 npm run demo 退出 0。Vitest 排除 dist 防止重复计数。测试数不等于设计验收编号数。
- npm run test:browser 最终 Edge 无头回归通过。本机编译入口临时内存库检查 NORMAL，覆盖 10/10，可用铁锭 70。测试服务已停止。只清理本次创建的空演示迁移库和备份恢复测试副本。

## 后续联机基线更新 · Paper 26.4.1

用户指定 D:\Workspace\TEST 供实测，后端固定 Paper 26.4.1 #73，不降级地图。ViaProxy 3.5.1 官方发布包 SHA-256 d2e5a69bea90e3b5d9e1c8be182070f9af22b008d1ba2ddae998bd3961be660c。配置位于 TEST\ViaProxy-StorageBot，仅本机监听。此前关于未连接的描述仅对应初始离线交付。

1.20.4 客户端在 CHANGE_DIFFICULTY 转译失败，1.21.11 在 custom_click_action 解码失败。独立 npm run test:paper 使用 26.1 经代理进入 26.4.1 PLAY，主世界区块连续观测 10043 ms，hp 20、food 20，拦截监测动作数 0，主动退出。未测试真实仓库、开箱、移动、聊天权限、搬运与死亡。未切换默认模式，真实写入仍禁用。

## Paper 26.4.1 实物更新 · 2027-01-01

- 测试服经用户授权布置。独立创造角色从空地放置两只普通木桶，并将 64 个原版圆石放入源桶第 0 槽。未使用管理指令，布置脚本未纳入机器人。私有坐标和 SQLite 库已忽略。
- src/adapters/paper-endpoint.ts 核验回环地址、ViaProxy 和后端版本。src/adapters/paper-test.ts 支持 --nearby。src/adapters/paper-warehouse.ts 限定两个测试桶、固定站位、独立库。第一次 observe 读到两个 27 槽容器，64/0。单次显式 arm 后复读 64/0。使用共享 exact 规划精确槽点击，每个有效槽点击请求完整窗口同步，等待服务端 window_items 并核对槽位和游标。取出后重开 59/背包 5，投放后重开 5/背包 0，再核源桶 59。断开后独立 observe 仍为 59/5，其他槽全空，背包和游标为空。
- 实库三轮 COMPLETE，唯一任务 COMPLETED，planned/taken/deposited 均为 5，TAKE 7/7、PUT 2/2，预留 0，integrity_check ok，foreign_key_check 无行。可用 npm run test:paper:scan 只读复核。A10 的单源拆分路径有实服证据，未覆盖同物品多源槽。以上补充先前的被动联机记录。限定试验不授予常驻机器人写权限。

## Paper 26.4.1 第二测试区

- 使用单独的本机配置和数据库，测试入口 src/adapters/paper-warehouse.ts、src/adapters/paper-pair.ts。独立创造角色布置普通单箱、双箱和 64+8 圆石后退出。临时布置脚本已清理。
- A02/A04 子项。确认同向左右半箱互相匹配，对应同一 54 槽实例。实际四邻接平地路径单程 4 格，进入测试区并返回待命点。未测试复杂绕障。
- A08/A46 子项。另一普通角色位于测试箱附近时，运行在移动及开箱前以 PLAYER_ACTIVE 退出，两箱均标记占用。该角色离开后，重跑等待冷却并完成只读盘点。没有覆盖点击过程中玩家改箱。
- A06/A10/A12/A51 子项。27 槽源箱第 0 槽 64 取 5，第 3 槽 8 未动。确认取出后结束连接代 3，撤销点击许可，连接代 4 核验身份、区块、库存、空游标与任务。源箱 59+8，双箱两侧读出空，运输槽 5，仅执行 PUT。投放后两侧均读到 5，运输区清空。唯一流水 COMPLETED，7 次取出相关点击与 2 次存入相关点击均获整窗回包。零残余预留，integrity_check ok，外键检查无异常。
- 有限场景仅在本机离线认证的测试服验证。连接中断由测试程序主动安排在已确认安全点。未验证崩溃、服务器回滚、未知游标或未确认点击后的自动恢复，不开放常驻实服写入。
- 最终 npm run test:paper:pair 和 npm run test:paper:scan 独立重登只读复核成功，新箱 59+8 与 5，旧木桶 59 与 5。npm run verify、npm run demo 通过，离线测试 40 项。

## Paper 26.4.1 第三测试区 · 分类与在途改箱

- 经本机 ViaProxy，独立测试角色布置主世界 (3..7, -60, 0) 的 5 个木桶。依次为 OVER、ROCK、IN、EX、FREE。机器人在 (5, -60, 2) 操作。测试入口 src/adapters/paper-sort.ts 调用 World.plan，src/adapters/paper-click.ts 复用逐次点击确认。配置和 SQLite 保存在本机。实服写入限定在明确授权的测试阶段，预期清单仅校验计划，不能作为任意仓库的常驻执行器。
- 初扫 ROCK 27×64 圆石，FREE 空且无分类。IN 的 7 个橡木原木触发 FREE 绑定 logs，重登仍保留。9 个圆石进入 OVER，4 个没有匹配规则的原版燧石进入 EX。
- A11 子项。取出 IN 第 4 格的 6 个云杉原木并确认在途后，在放入之前安排第二个客户端进入。检测到附近玩家时暂停，期间仅有 2 次已确认取货点击。玩家把 3 个白桦原木放进 FREE 第 2 格后离开。冷却 30 秒后复查源桶、背包与目标桶，按容量重新选择第 3 格，更新在途任务并放入。重开核对 7、3、6，未重复取出。此处为受控时点，未测试同一点击发出至回包间的并发修改。
- 石料仍满时无后续计划。独立角色从 ROCK 第 27 格取走 64 个圆石并保留。下一轮规划将 OVER 的 9 个圆石放入该格，ROCK 共 1,673，OVER 与 IN 清空。未覆盖 A07 的溢出区也满或运输区已满。
- 5 笔 COMPLETED，20/20 点击获整窗确认，零预留，SQLite integrity_check ok，foreign_key_check 无异常。npm run test:paper:sort 独立重登复查 5 桶与空运输区，next null。python tools/check_contract.py、npm run verify（40 项测试及 5 组演示）、npm run demo 均通过。以上为本机离线认证的有限实服验证。

## M2 / M6 · A07、A08 玩家占用时的选箱

- src/world.ts 让规划和预览等待高优先级目标复核，避免用旧的满箱快照决定分配空箱或转入溢出。同级已核验半堆与其他分类仍可工作。
- tests/integration/warehouse.test.ts 新增两例。修复前玩家开箱后错误选择 O1，修复后先处理木材，冷却结束并复核后仅补 4 个铁锭。另一例校验同级半堆和预览。
- 在项目根目录执行 python tools/check_contract.py、npm ci --prefer-offline --no-audit、npm run verify、npm run demo 均通过。沙箱限制回环连接，允许本机连接后完整验证通过。44 项测试（10 + 29 + 5）、构建及五组演示通过。主场景 5 次搬运，剩余计划和在途均为 0。本轮未连服，玩家并发改箱仍待联机复测。

## Paper 26.4.1 · ViaProxy 联机复测

- 使用 npm run test:paper 验证代理连接。两次只读登录均稳定超过 10 秒，受监测动作 0。两次均已正常关闭测试进程。
- src/adapters/paper-test.ts 增加主背包和快捷栏占用槽号及数量。tsc --noEmit 通过。test:paper:sort 的 observe 入口因 BAG 在开箱前停止。复测发现预留槽有物品，来源未确认，未移动、未消费，未完成五桶复核。Essentials 报告不支持当前服务端版本，插件功能未验。

## M3 / M6 · A79、A81 预留槽与只读盘点

- src/adapters/paper-inventory.ts、paper-sort.ts 和 tests/unit/protocol.test.ts。仅 observe 允许末格有可辨认的原版堆，逐窗比对背包基线，禁止据此授予食物权限。arm 测试仍要求空包。测试覆盖数量、变体、未知物品、运输槽占用及模式隔离。
- npm run verify 和 npm run demo 通过，45 项测试及五组模拟场景通过。Paper 26.4.1 经 ViaProxy 执行 paper-test 和 paper-sort observe 通过，五桶盘点完成，无下一步计划。未开启实服写入，未测试盘点中途改包。

## M4 · 常驻写入适配与故障矩阵（离线）

- src/adapters/paper-click.ts、mineflayer.ts。收到整窗包时立即保存视图，防止同一批后续更新覆盖证据。发送失败清理监听。阶段切换与首次意图原子提交，检查来源、变体、数量、动作序号与前序回执。补给按前一条确认序号推进。
- src/store.ts、src/adapters/death.ts。重开与断线时同步隔离未确认任务、订单与输出箱，保留预留。重复死亡回调去重，确认复活后再次死亡保留两次证据。src/adapters/resident.ts、src/survival/index.ts 在补足时结束本轮补给，生存确认必须符合原意图且无未决点击。
- tests/integration/paper-click.test.ts（12 项）。A10、A12、A13、A15、A19、A41、A42、A55、A98、A100 子项。真实 SQLite，合成窗口更新。验证拆堆、存放、归还、写库失败、连续回包、撤权、断线、换窗、补给回执与禁止重放。
- tests/integration/resident.test.ts（27 项）。A08、A11–A13、A41–A42、A51–A52、A55、A66–A67、A69–A72、A76、A78、A82、A84、A88–A91 子项。模拟 Mineflayer 与端点，调用实际 Resident、Delivery、DeathRecovery，覆盖固定及动态交付、九个点击逐一拒绝、两处重连、库重开、玩家冷却、改投、取消归还、进食和重生。仓外返回只在合成场景验证。
- python tools/check_contract.py、npm ci --prefer-offline --no-audit、npm run verify、npm run demo 通过。11 单元、68 集成、5 端到端，共 84 项。五组演示及构建通过。主场景 5 次搬运，剩余计划 0，在途 0。
- 本轮没有实服写授权，未进行联机写入、主动死亡或真实返回。仍需在获准的 26.4.1 测试仓以低价值物品复测实际协议时序、断线与交付。未认证的协议、特殊物品和无法核验的聊天入口保持禁用。未宣称完整 A01–A100 或生产验收。

## M5 · 全仓总览、阻断复核与未知物品规则

- src/api.ts、web/src/App.vue、web/src/RuleEditor.vue、locales 和双语 README。总览按全仓计数，地图按 X/Z 合并楼层。管理员可筛选当前与已恢复阻断，查看最近 50 条历史与只读复核条件。规则表单支持安全字段、双语名称、五种策略和分类。预览包含件数及受限原因，配置、库存或规则变化后拒绝旧预览，活动预留期间禁止发布。切换身份清理页面私有数据。
- tests/e2e/api.test.ts 新增三例，覆盖 205 个变体、A33–A34 规则保护和 A36/A44/A48 阻断权限子项。tools/browser.mjs 覆盖 A16/A21–A23/A33 的 Edge 子项，验证语言切换、搜索、订单、筛选、拒绝试写、切换身份、草稿刷新、预览和发布只读规则。
- python tools/check_contract.py（356 个双语键）、npm ci --prefer-offline --no-audit、npm run verify（11 单元、68 集成、8 端到端，共 87 项，构建及五组演示）、npm run demo、npm run test:browser 通过。主场景 5 次搬运，剩余计划与在途均为 0。Edge 连接模拟仓库，未进行联机写入。可信名单编辑仍为 JSON，实服管理员操作与断网期间的页面体验仍待联调。

## M5 · 可信名单表单、任务回执、订单进度与联机只读网页

- web/src/TrustEditor.vue、web/src/App.vue、src/api.ts 和两份词表。按 UUID 查找，新增默认仅网页查询，支持按通道、模式、固定箱、分类与数量授权、UTC 到期及停用。订单详情展示逐行进度，任务详情展示源、目标和回执。Socket 断线提示并重连重查。中英文 README 已更新。
- tests/e2e/api.test.ts、tools/browser.mjs 覆盖 A16、A21、A59、A61–A62 子项。旧版本提交返回 409，撤权断开私有订阅，过期玩家不能签发授权。Edge 模拟检查 390 × 844 视口、切换语言保留表单、撤销授权、逐行交付、任务确认和断线期间的库存变化。
- tests/paper-web.ts、src/adapters/paper-sort.ts、package.json 提供 npm run test:paper:web。本次先 npm run web，使用本机 ViaProxy 连接 Paper 26.4.1，执行 paper-test 和 paper-sort observe --web。五桶只读盘点、中英文总览、库存接口所有在场变体数量一致。测试实例无管理员令牌与调度，背包基线一致，服务正常退出。未进行真实下单、授权写入或搬运。
- python tools/check_contract.py（411 个双语键）、npm ci --prefer-offline --no-audit、npm run verify（11 单元、68 集成、9 端到端，共 88 项，含构建与五组演示）、npm run demo、npm run test:browser 通过。剩余联机项包括真实授权写入和管理员控制联调。移动布局使用 Edge 窄视口，未使用手机真机。

## M5 · Paper 网页交付与断线恢复

- 本机专用 Paper 26.4.1 经 ViaProxy，使用私有仓库配置和独立测试角色。先执行登录探测，再在 Edge 管理页等待完整盘点并启用搬运。领取旧订单后，两只输出箱经间隔复读释放。固定箱、动态箱预览均无物品点击，提交均返回 202。
- 固定箱订单 6 次点击均确认。动态箱订单在取出确认、关窗且光标为空时断开，重连出现 PAUSE。网页恢复后重新核验在途物品，重新授权后只执行 2 次投放点击。独立角色领取并复开两只箱子，核对数量及清空状态。联机脚本使用本机私有数据，未加入默认测试。
- src/adapters/mineflayer.ts 在每次连接等待 spawn 和首次 forcedMove 后启动盘点，避免把晚到的首次定位当作搬运期间的位置纠正。tests/unit/protocol.test.ts 覆盖两种顺序和重复定位，运行 npm run test:unit。
- 修复后重复动态订单。同一进程内在 3 次取货点击全部确认后断线，重连后先以未授权写入状态复查 10 个容器，自动核验恢复后仅执行 2 次投放点击。订单 DELIVERED，无残留预留和未确认点击，SQLite 完整性与外键检查通过。最后一单留在动态箱待领取。尚未联机验证点击回执丢失或死亡恢复。
- python tools/check_contract.py、npm ci --prefer-offline --no-audit、npm run verify（12 单元、68 集成、9 端到端，共 89 项及五组演示）、npm run demo、npm run test:browser 通过。
