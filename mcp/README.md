# 小主角 · MCP server

把「小主角」的绘本引擎按 [MCP](https://modelcontextprotocol.io) 协议暴露出去，
让 Claude Desktop / Claude Code 这样的客户端能**看得见**这个家庭的书架，
并真的编一本、画一本。

这一层不是新写的一条流水线：它包的是 `src/lib/engine/` 那四个动作
（`buildCharacterCard` / `planBook` / `illustrateBook` / `runBook`），
而过程走的是 `events.ts` 那份**早就在那儿的事件协议**——
那个文件头上写着「同一串事件喂三个消费者：前端可视化、**MCP 工具返回**、过程日志」，
这里就是它承诺过的第三个消费者。

---

## 先读这三条

1. **它是本机操作员的工具，不是公网接口。** 身份来自 `--user=<userId>`，
   没有登录、没有鉴权。它按那一行的 userId 去读 `<ASSET_ROOT>/u/<userId>/` 那一片资产。
   **不要**把它挂到任何别人连得上的地方。
2. **`--mode=live` 会真的花钱，而且会扣额度。** 出图实测 6–12 秒一张（2026-10-21，qwen-image-3.0；单价按厂商计费，本仓不记），一本 20 页的书几分钟到十几分钟。
   2026-10-30 起，`live` 那一档的 `illustrate_book` **先扣 1 本额度再开画**，一页都没画出来就退——
   与网页那条同一个判据。要扣就得知道"按谁扣"，见下面「live 要扣额度」那一节。
   想先看看它长什么样，用 `--mode=stub`——那一档**一分钱不花**，
   它用仓库里那份固定替身（`src/lib/stub-fixture.ts`）把整条路走完，**也不动额度**。
3. **`illustrate_book` 是异步的。** 它立刻返回「开工了」，进度靠 `book_status` 收。
   理由：一本 20 页的书要几十分钟，任何客户端的工具超时都撑不过去——
   让一个**必然超时**的工具存在，就是把这一栏做成一次演示事故。
   代价是**别关客户端**：这个进程一退，那一轮就断了。

---

## 起法

```bash
node mcp/server.mts --user=1 --mode=stub
```

| 开关                         | 说明                                                                                                                                          |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `--user=<userId>`            | **必填**。没有它当场拒绝启动（`asset-scope.ts` 那条"防的不是攻击者，是防我们自己忘了那道闸"）                                                 |
| `--mode=stub\|offline\|live` | 缺省 `live`。`stub` = 仓库里的固定替身（不花钱）；`offline` = 回放录好的 manifest（要 `--manifest=`）；`live` = `.env.local` / 管理页配的模型 |
| `--asset-root=<path>`        | 缺省是 `ASSET_ROOT` 环境变量，再缺省 `.out/web`                                                                                               |

`--mode=stub` 会顺手把这一档要的那个孩子（小宇）与他的角色卡**摆好**——
看不见孩子的演示等于没走这条路。

### live 要扣额度：`MCP_ACCOUNT` / `MCP_PASSWORD`

`illustrate_book` 在 `live` 那一档**开画之前扣 1 本额度**（一页都没画出来就退）。
扣减那一条整条在 Java（`/api/credits/spend`），要一张会话票；而 MCP 没有浏览器，
所以票是**现登来的**：

```bash
# .env.local（与模型密钥同一个落点，永不入库）
MCP_ACCOUNT=123456
MCP_PASSWORD=********
```

四条要说清的：

- **不写就拒开**：`live` 的 `illustrate_book` 会回一句"没有配扣额度的账号"，
  **一页都不画**。这里没有"先画着、回头再补"这条路——那条路就是原来那个洞。
- **`--user` 必须就是登录的那个人**：对不上当场拒（否则钱从一个人身上扣、
  书画进另一个人的目录，两件事都看不出来）。
- **扣在哪个后端由 `BACKEND_URL` 决定**：指 `http://127.0.0.1:8080` 扣本地库；
  指线上那台就扣线上那个账号的额度（那一侧才是真钱）。后端没通也是**拒开**，不是"放过"。
- **`stub` / `offline` 不扣**：那两档出的图是替身与录像，一分钱不花，动额度才是错账。

★ 票 7 天过期，进程里缓存着，401 会自动重登一次——不用重启。

---

## 注册到客户端

### Claude Code

```bash
claude mcp add xiaozhujue -- node mcp/server.mts --user=1 --mode=stub
claude mcp list
```

仓库根上跑（`node` 要 ≥ 22.18：它靠原生类型剥离直接跑 `.mts`）。
加完之后可以 headless 问一句：

```bash
claude -p "用 xiaozhujue 看看这个账号下有哪些孩子"
```

### Claude Desktop

编辑 `claude_desktop_config.json`
（macOS：`~/Library/Application Support/Claude/`；Windows：`%APPDATA%\Claude\`）：

```json
{
  "mcpServers": {
    "xiaozhujue": {
      "command": "node",
      "args": ["mcp/server.mts", "--user=1", "--mode=stub"],
      "cwd": "E:/project/once-upon-me"
    }
  }
}
```

★ **`cwd` 必须给仓库根**：`.env.local`、`scripts/fixtures/demo-plan.json`、
`public/book/` 都是相对当前目录找的（与 `scripts/engine-run.mts` 同一条约定）。

### WorkBuddy（第三方客户端）

WorkBuddy 的「自定义连接器 → 配置 MCP」里有个 `mcp.json` 编辑器，用它模板里的
**「本地进程型」**那一档（另外两档是远程 HTTP / SSE，接不了这份 server——理由见文首第 1 条）：

```json
{
  "mcpServers": {
    "xiaozhujue": {
      "command": "node",
      "args": ["E:/project/once-upon-me/mcp/server.mts", "--user=1", "--mode=stub"],
      "cwd": "E:/project/once-upon-me"
    }
  }
}
```

四个会卡住的点：

1. **写完要点「信任」**，否则配置不生效。启用后应当**列出 9 个工具**——这个数字就是接对了的判据。
2. **`node` 最好是绝对路径**：Windows 上 GUI 程序常常不继承 shell 的 PATH，
   先 `where node`，再把 `command` 换成 `C:/Program Files/nodejs/node.exe` 那样的全路径。Node 要 ≥ 22.18。
3. **`cwd` 给仓库根**（理由同上一条 ★）。若那个客户端不认 `cwd` 字段，退回用 cmd 包一层：

   ```json
   {
     "mcpServers": {
       "xiaozhujue": {
         "command": "cmd",
         "args": [
           "/c",
           "cd /d E:\\project\\once-upon-me && node mcp\\server.mts --user=1 --mode=stub"
         ]
       }
     }
   }
   ```

4. **`--user=<userId>` 就是身份**：`1` 是仓库自带的演示孩子（小宇）。
   要看自己账号，换成那一行的 userId——第一次接建议先用 1，因为 `--mode=stub` 会顺手把小宇摆好。

★ 前提：客户端得跑在**这台机器**上。所谓"本地进程型"如果其实是在它自己的服务器上起的进程，
它读不到本机资产，那就接不了，没有绕法。
★ 先 `--mode=stub` 确认能列出孩子，再改 `--mode=live`。`live` 会真的花钱；
而 `illustrate_book` 一本要几十分钟，**关掉客户端那一轮就断了**（进度靠 `book_status` 收）。

---

## 九条工具

| 工具                 | 干什么                                                         | 花钱                                     |
| -------------------- | -------------------------------------------------------------- | ---------------------------------------- |
| `list_children`      | 这个账号下的孩子（名字 / 年龄档 / 兴趣 / 有没有形象）          | 不花                                     |
| `character_card`     | 一个孩子的角色卡：锚点 + **画师真正会拿到的那一段** + 核对清单 | 不花                                     |
| `list_books`         | 书架（书号 / 书名 / 形态 / 读到几页 / 做到哪一步）             | 不花                                     |
| `read_book`          | 一本书的正文全文（含画面场景与选择点）                         | 不花                                     |
| `book_status`        | 做到哪一步：最近的若干条过程（人话）+ 计数                     | 不花                                     |
| `plan_book`          | 编一版故事（**不画图**）                                       | 1 次文本调用（独读版）/ 4–5 次（共读版） |
| `illustrate_book`    | 按盘上那版故事出图（**异步**）                                 | **每页一次出图** + 开画前扣 1 本额度     |
| `edit_page`          | 改一页的字（正文 / 画面 / 出图提示词），改完过内容闸门         | 正文改过且这本有配音时，重录这一页       |
| `rerun_illustration` | 重画已经画完的一页（**同步**，跑完才回）                       | **又出一次图**                           |

前五条只读本地，所以**没配模型密钥也读得动**——`providers` 是惰性建的，
只有后四条才会去要密钥。

两条写工具都要带 `expectedStoryDigest`（`read_book` 打出来的「故事指纹」）：
盘上那一版被改过（多半是家长刚在网页上改完）就整条拒绝，免得拿旧稿覆盖。
`scene` / `imagePrompt` 只在**这一页还没画**的时候能改；画过的页要换画面走
`rerun_illustration`。

### 一次典型的会话

```
你：给小宇做一本关于恐龙的独读版绘本

Claude：→ list_children           （看看有没有叫小宇的、他多大了）
        → character_card          （他长什么样，画面描述才好对齐）
        → list_books              （他读过什么，别重复）
        → plan_book               （编一版；进度条上会一行行过）
        ← 《小宇的恐龙朋友》，书号 xiaolu-r1-xxxx，7 个节点

Claude：故事编好了，念给你听……（把正文贴出来）
        要现在出图吗？大概 3 分钟、7 张。

你：出

Claude：→ illustrate_book         （立刻返回"开工了"）
        → book_status             （隔一会儿问一次）
        ← 已经画完
```

★ 「要现在出图吗」这一步不是协议要求的，是**产品该有的**：
出图是这条流水线上唯一真花钱的一步。工具描述里写清了代价，
所以模型自己会先问一句——如果它不问，那是提示词该改，不是客户端的问题。

---

## 它怎么保证没有骗人

`node scripts/mcp-session.mts` 会起一个真的 server、按协议驱动它，
把 14 条判据逐条打出来。其中三条是承重的：

1. **同一本书、同一串事件**：走 MCP 编出来+画出来的 `book.json`
   去掉时间字段后与 `node scripts/engine-run.mts --mode=stub --retrieve` **逐字节相同**；
   事件流**语义相同**（30 条：全局事件按序比，页级事件按页号归并——出图并发池会打乱
   页与页的交错，但同一页内部的先后照旧）。
   ——两者共用同一份固定替身（`src/lib/stub-fixture.ts`），所以这条判据比的是
   **同一条代码路径**，不是两份"恰好一样"的代码。stub 档的页数按剧本走（4 页），
   不拿 shared 的产品默认 8 页去撞 v6 的硬页数校验。
2. **进度通知是判别对照**：给 `progressToken` 收得到、**不给就一条都没有**。
   只测一半的话，一个"无条件发通知"的实现会全绿。
3. **插画事件指的是真的文件**：事件流里那 7 个 `assetPath`（6 页 + 封面）逐个 stat 一遍。
   少了它，"同一串事件"可以靠两串**都指向空气**的事件流满足。

会话记录落在 `.out/mcp-session/`：`transcript.jsonl`（双向）+ `summary.json`。

---

## 已知的坑（不假装解决了）

- **两个进程现在看同一把锁**（2026-12-08 改的）。原来"这本书在跑"只记在各自的进程里，
  同一本书可以从 MCP 与网页两头同时开跑、额度扣两次。现在租约落在
  `<资产根>/.leases/` 的一个文件上（`src/lib/run-lease.ts`），`illustrate_book`
  在**扣额度之前**拿它，拿不到就一页不画、一分不扣。
  ★ 仍然欠着的那一半（90 秒沉默不等于死亡、被接管的旧进程不打断、本机时钟、
  资产根不可写时退化成进程内）写在 `docs/known-tradeoffs.md`「租约」那一节。
  ★ 本机量具：`node scripts/mcp-lease-race.mts`（三个进程级判据，含"额度只扣一次"）。
- **客户端断开 → 这一轮跟着死**（异步那条的代价，见上面）。
  额度不会跟着丢：下一轮画同一本书时**开画前会先结清上一轮**（日志里一条 `illustration`
  都没有 = 上一轮一页没画出来），服务下次起来也有一次全站对账。两条的细节在
  `docs/known-tradeoffs.md`「扣了、进程没了」那一段。
- **自写 JSON-RPC 的兼容性风险**：协议版本、通知语义、错误码都要自己守，
  靠一个真客户端的会话摁着。翻案条件见 ADR-0012。
