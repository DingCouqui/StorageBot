# StorageBot · 开发 Agent 执行入口

后续联机测试固定使用 Paper 26.4.1 和 ViaProxy，按 src/adapters/paper-endpoint.ts 校验测试环境。先运行 npm run test:paper 核验连接。仅使用本机离线测试身份，需要登录时先告知用户。默认模拟和实服写入授权条件不变。

你负责在此目录从零实现 StorageBot。项目名固定为 **StorageBot**，npm 包名用 `storagebot`，私有包。当前交付物是实现规格、初始 SQL 和验收样例。先读 `DESIGN.md` 全文，再检查 `config/`、`db/`、`acceptance/` 和现有代码。以本目录为独立项目根。不要修改同名的第三方 StorageBot 或父目录里的参考仓库，不复制第三方项目代码。

## 直接开始

1. 检查当前目录、Git 状态、Node 24、npm 和本地工具。保留已有文件和用户改动。若已实现一部分，按验收项查缺补漏。
2. 在根目录执行 `python tools/check_contract.py`，验证设计包的 SQL 与验收样例。这个脚本只用 Python 标准库。它不替代应用测试。缺少 Python 时仍继续构建 TypeScript 实现。
3. 创建 `PROGRESS.md`，按 DESIGN 第 12 节记录每个阶段的状态、文件、复现命令、结果和阻塞。按 M0 到 M6 实现，完成一阶段就运行相应测试并继续，不要只输出计划或等候逐阶段确认。
4. 第一条完整路径必须能在没有账号、网络服务或 Minecraft 服务器时运行。实现内存模拟世界、可控时钟和真实 SQLite，运行 `npm run demo`，验证 `acceptance/scenario.json`，再接真实 Mineflayer 适配器。安装依赖时需要可用的 npm 源，生成并提交 package-lock.json。
5. 目标交付包括代码、配置校验、迁移、测试、只读网页和管理员控制、中英双语 README、部署和恢复手册。最终执行 `npm ci`、`npm run verify`、`npm run demo`。报告每项证据及未验证范围。

## 不可改变的约束

- 纯 Mineflayer 普通账号，无服务端权限。玩家可自由操作全部容器。只保留可信名单与订单必要身份引用，不建立玩家手动存取流水，不记录聊天、令牌或登录凭证。
- 默认仅运行模拟世界。真实服务器、账号、版本、坐标未提供，不猜测或连接。参数缺失只阻塞真实联机验收。真实模式默认只读，只有明确配置且操作方主动启用写入才搬运；演示配置不能用于真实写入。
- 单机器人、单动作执行器。玩家优先。越界、仓库身份不匹配、状态不确定、无法确认物品变体时停止相关写入。禁止盲重试已发出的物品操作。
- 不自动挖放方块、不丢物、不拆潜影盒、不向服务器发送管理指令。自动归类只覆盖显式启用的储存范围。
- 不把模拟测试写成实服通过。没有实服时完成全部可离线实现和测试，交付剩余联机清单。不要为通过测试删除安全条件、伪造服务端确认或替换验收期望。

## 资料优先级

用户最新明确指示优先。行为和验收以 DESIGN.md 为准，初始持久化约束以 db/001_initial.sql 为准。示例只定义演示世界。若发现矛盾，记录并修正最小范围，优先保护玩家物品，保留兼容迁移。交付前清理仓库中误加入的本地账号缓存、数据库和密钥，保留用户原有数据。

必交付简体中文与英语，按 DESIGN.md 第 10.1 节扩充 locales/ 两份种子词表，完成 A01–A100，包含双语网页、物品检索、命令行、消息与使用手册。

## 1.0 必交付 · 通用自定义物品

按 DESIGN.md 第 7.1 节实现所有材质的识别、五种操作策略、双语未知物品中心和规则发布。不得仅为 paper 特判。按 001、002、003、004、005 顺序执行 db/ 下全部迁移。读取 config/custom-items.demo.json、acceptance/custom-paper.json、acceptance/custom-materials.json；实现并执行 npm run demo:custom，纳入 verify。完成 A01–A100。默认未知只读，严禁测试规则进入正式库。

## 1.0 必交付 · 阻断、降级与自动恢复

执行 DESIGN.md 第 8.4–8.8 节。加载 config/recovery.yaml，完成 db/003_recovery.sql、双语阻断面板、授权恢复、局部故障隔离和 A36–A55。按 acceptance/recovery.json 实现 npm run demo:recovery 并纳入 verify。只读探测不能演变成权限试写。首次无写入授权，同进程临时断线默认可核验恢复；普通故障无需管理员逐条解锁。报告受阻期间仍可工作的范围、未确认物品与未测实服条件。

## 1.0 必交付 · 取货

按 DESIGN.md 第 10.2–10.5 节实现可信玩家管理、游戏私聊和公共聊天、Web 网站、管理员控制台、统一订单和固定/动态输出箱。读取 config/orders.demo.yaml、db/004_orders.sql、acceptance/orders.json。将 npm run demo:orders 加入 verify，完成 A56–A75。四入口均须交付；身份不可验证时关闭对应游戏入口，不能按显示名猜测。共享箱只确认投放，无法保证由下单者领取。

## 1.0 必交付 · 生存管理

执行 DESIGN.md 第 8.9 节与 A76–A100。使用 config/survival.demo.yaml、db/005_survival.sql、acceptance/survival.json，将 npm run demo:survival 纳入 verify。饥饿条目标 20，低于 20 即安排安全进食，优先从专属来源补给，可按服开启普通仓库补给并配置独立白名单和每种食物最低留存。将 acceptance/warehouse-food.json 纳入 demo:survival，按场景覆盖开关，模拟空储备、普通候选分布于足够多的未占槽，预留单独占槽，special 表示额外插件物品数量。按次核对死亡前后实物，不假设服务器死亡保留规则。唯一额外返回指令为经服规允许、按服选配的固定 /home，默认关闭。禁止自定义饥饿、体力、口渴与死亡惩罚插件逻辑。切勿在实服主动制造死亡。
