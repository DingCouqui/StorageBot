# StorageBot｜交接说明

把压缩包解压到新的项目目录，将其中的 StorageBot 文件夹作为 Agent 的工作区。包含同名参考项目时请保持目录分离。所有文件用 UTF-8 保存。

## 可直接发送给开发 Agent 的指令

> 在当前目录实现 StorageBot。先读 AGENTS.md 和 DESIGN.md，再运行 python tools/check_contract.py。按 M0–M6 连续开发并完成 A01–A100 自动验收，持续更新 PROGRESS.md。优先打通无账号可运行的模拟闭环，再实现纯 Mineflayer 适配器、SQLite 库存和中英双语 Web 管理台。无真实参数时完成全部离线工作并明确列出联机待验项。禁止连接猜测的服务器或默认启用真实搬运。完成后给出可复现的构建、启动、测试、备份与恢复步骤，区分实际测试结果和未测试内容。

## 文件导航

| 文件 | 用途 |
|---|---|
| [AGENTS.md](AGENTS.md) | 执行约束和交付要求 |
| [DESIGN.md](DESIGN.md) | 行为规范、接口、算法、故障恢复和验收矩阵 |
| [config/demo.yaml](config/demo.yaml) | 可控模拟仓库，不能直接拿来管理真实仓库 |
| [.env.example](.env.example) | 环境变量和默认安全模式 |
| [db/001_initial.sql](db/001_initial.sql) | SQLite 首次建库脚本 |
| [acceptance/scenario.json](acceptance/scenario.json) | 演示场景输入和期望槽位 |
| [tools/check_contract.py](tools/check_contract.py) | 无第三方依赖的文件包自检，Python 3.10+ |
| [.gitignore](.gitignore) | 排除本机配置、账号缓存和数据 |

当前文件包是设计和验收基线。npm 脚本与机器人程序由开发 Agent 按规格实现。仅 Python 校验脚本现已可运行。

## 实服阶段再准备

服务器地址、端口、Minecraft Java 版本和认证方式；专用账号；维度、边界、允许通道、待命点与容器角色；分类与异常策略。将本机配置放在 config/local.yaml 和 .env，保持示例不变。不要把账号令牌或密码交给 Agent。联机先用 observe 核对测试区，再由操作方决定是否启用真实搬运。

必交付简体中文与英语，按 DESIGN.md 第 10.1 节扩充 locales/ 两份种子词表，完成 A01–A100，包含双语网页、物品检索、命令行、消息与使用手册。

## 1.0 必交付 · 通用自定义物品

按 DESIGN.md 第 7.1 节实现所有材质的识别、五种操作策略、双语未知物品中心和规则发布。不得仅为 paper 特判。按 001、002、003、004、005 顺序执行 db/ 下全部迁移。读取 config/custom-items.demo.json、acceptance/custom-paper.json、acceptance/custom-materials.json；实现并执行 npm run demo:custom，纳入 verify。完成 A01–A100。默认未知只读，严禁测试规则进入正式库。

## 1.0 必交付 · 阻断、降级与自动恢复

执行 DESIGN.md 第 8.4–8.8 节。加载 config/recovery.yaml，完成 db/003_recovery.sql、双语阻断面板、授权恢复、局部故障隔离和 A36–A55。按 acceptance/recovery.json 实现 npm run demo:recovery 并纳入 verify。只读探测不能演变成权限试写。首次无写入授权，同进程临时断线默认可核验恢复；普通故障无需管理员逐条解锁。报告受阻期间仍可工作的范围、未确认物品与未测实服条件。

## 1.0 必交付 · 取货

按 DESIGN.md 第 10.2–10.5 节实现可信玩家管理、游戏私聊和公共聊天、Web 网站、管理员控制台、统一订单和固定/动态输出箱。读取 config/orders.demo.yaml、db/004_orders.sql、acceptance/orders.json。将 npm run demo:orders 加入 verify，完成 A56–A75。四入口均须交付；身份不可验证时关闭对应游戏入口，不能按显示名猜测。共享箱只确认投放，无法保证由下单者领取。

## 1.0 必交付 · 生存管理

执行 DESIGN.md 第 8.9 节与 A76–A100。使用 config/survival.demo.yaml、db/005_survival.sql、acceptance/survival.json，将 npm run demo:survival 纳入 verify。饥饿条目标 20，低于 20 即安排安全进食，优先从专属来源补给，可按服开启普通仓库补给并配置独立白名单和每种食物最低留存。将 acceptance/warehouse-food.json 纳入 demo:survival，按场景覆盖开关，模拟空储备、普通候选分布于足够多的未占槽，预留单独占槽，special 表示额外插件物品数量。按次核对死亡前后实物，不假设服务器死亡保留规则。唯一额外返回指令为经服规允许、按服选配的固定 /home，默认关闭。禁止自定义饥饿、体力、口渴与死亡惩罚插件逻辑。切勿在实服主动制造死亡。
