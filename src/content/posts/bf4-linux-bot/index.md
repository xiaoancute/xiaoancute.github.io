---
title: 在 Linux/Wine 上跑通《战地 4》人机 Mod：从黑屏卡死到 64 人 Bots 激战的完整复盘
published: 2026-12-07
description: 记录在 Linux（Proton/Wine）环境下折腾《战地 4》LAN BOT mod 的完整过程：从端口拓扑、EA Nucleus、dinput8 hook，到逆向客户端原生状态机、Origin SDK 环境门，再到手写 cabinet.dll 替身实现 XPRESS_HUFF 导航解压，最终让 63 个 bot 真正动起来。
image: ./images/ingame.png
tags:
  - Linux
  - Wine
  - Proton
  - 战地4
  - 逆向工程
  - 排障
category: 技术折腾
draft: false
slug: bf4-linux-bot
---

> 目标：在不装 Windows 的前提下，用 Linux + Proton/Wine 跑起《战地 4》的人机补丁（BF4 LAN BOT，作者 Miksaka_Mikoto_01），进入本地服务器与 63 个 bots 开战。

这套 mod 在 Windows 上几乎是“开箱即用”的，但搬到 Wine/Proton 之后，真正棘手的并不是服务端，而是 **客户端原生登录状态机、Origin SDK 的两道隐藏环境门，以及最后那块卡住所有 bot 生成的导航包解压**。

先看最终跑通后的成果：

- **登录链路打通**：客户端顺利完成 `UserAuthenticated → postAuth → updateNetworkInfo → getTelemetryServer → joinGame`，启动器状态从 `State_NotLoggedIn` 一路走到 `State_Game`。
- **64 人满编激战**：专用服务器从 `Connected players: 1` 变为 `63/66`，客户端进入后达到 `64/66`，票数正常跳动。bot 会寻路、占点、开火、救人，还会用 mod 自带的台词库在聊天框互动。
- **全解锁与统一管理**：开启 `vars.unlockMode all` 解锁全武器、配件与载具，并把日常启停、换图和人机数量控制收进了一个自建中文网页后台和统一命令 `bf4` 里。

![进服后的第一人称视角](./images/ingame.png)

---

## 先看结论：排雷速查表

在展开完整的排查过程前，先把整条链路里最容易踩的 **8 个雷** 整理成对照表，方便遇到相同症状时直接定位：

| 你看到的现象 | 真正卡在哪一层 | 常见误判（坑） | 正确解法 |
|---|---|---|---|
| 启动器停在 `State_NotLoggedIn`，服务端只有 `preAuth` + `ping` + `GET /connect/auth 404` | **Blaze preAuth 广告地址** | 以为要自己实现 HTTP `/connect/auth` 服务 | 把 `BF4BlazeServer.exe` 硬编码的 `nucleusConnect` / `nucleusProxy` / `xblTokenUrn` 改为 `http://127.0.0.1` |
| 服务端日志出现 `peer=127.0.0.1:50000` 连向 `10041`，游戏本体却连 `10040` | **dinput8 hook 端口冲突** | 以为服务端必须改成从源端口字典认证 | 服务端改 `ListenAddress=127.0.0.2`，`ServerIP=127.0.0.1`，hook 独占 `127.0.0.1:10040` 并把上游从 `10041` 改为 `10040` |
| 客户端连不上服务端，或 TLS 握手直接断开 | **SSL 校验补丁失效** | 以为 Wine 缺少根证书 | `dinput8.dll` 自带特征码对 build `179547` 匹配失败，静态改 `bf4_no_drm.exe` 偏移 `0x6c94ab`（`0x85 -> 0x84`） |
| 命令行传了 `-blazeIP` 和 `-authCode`，但 hook 连错地址 | **dinput8 参数缓冲区溢出** | 以为命令行参数顺序无所谓 | hook 用 `strncpy(..., 500)` 写间隔 `0x30` 的缓冲，`-authCode` 放后面会冲掉 `-blazeIP`，**`-blazeIP` 必须放最后** |
| 浏览器点进服报错 `launcher_unavailable` | **浏览器跨域（CORS）** | 以为 `BF4Launcher.exe` 没启动 | 页面在 `127.0.0.2`、launcher 在 `127.0.0.1:32170` 触发跨域；用 `127.0.0.1:80 -> 127.0.0.2:80` 反代并改写 `/prepare` 返回的 `-blazeIP` |
| 游戏黑屏加载、状态机永远停在 `State_NotLoggedIn` | **客户端原生状态机** | 以为缺 `EAWebKit`/媒体库，或强行触发 `doLogin` | `State_NotLoggedIn` 对 `"sp"` 默认选 `Mode_SilentOnline(1)` 且 Sparta UI gate 拦截了流启动；改 `0x23D30E` 为 `Mode_Online(2)` 并 NOP 两个 Sparta gate |
| gdb 显示 `OriginSDK` 已初始化，但 `127.0.0.1:3216` 零流量 | **Wine 环境门（缺失系统组件）** | 以为走了 `warsaw_snowroller` 命名管道，或 Wine 管道/IPv6 有 bug | `OriginSDK::Initialize` 在 `connect(3216)` 前会 `CreateProcessW(ClientPath)`；注册表指向 `sdiagnhost.exe`，Wine prefix 里没有该文件，复制 `hostname.exe` 冒充即可 |
| 成功进服但 `Connected players: 1`，日志报 `navigation decompressor unavailable` | **Wine 缺失 XPRESS_HUFF 解压** | 以为替换微软原版 `cabinet.dll` 就能解决 | Wine 既缺 Compression API 又缺 `RtlDecompressBufferEx`，且 hook 把 `CreateDecompressor` 返回 `0` 当失败；需自建 `cabinet.dll` 替身并内置解码器 |

---

## 一、架构摸底：五个进程如何配合

把复杂的 Wine 私服跑通，最忌讳“同时改五六个地方然后祈祷它能 work”。盲目改配置前，先通过 `ss -ltnp` 和日志理清每个组件在链路里的职责：

| 组件 | 作用 |
|---|---|
| `BF4BlazeServer.exe` | C# / NativeAOT 编写的 Blaze 模拟器 + 本地 Battlelog（80/443）+ Redirector（42127） |
| `bf4_server_final.exe` | BF4 专用服务器，连接 `10041`，开 UDP `25205` 跑地图与 bots |
| `bf4_no_drm.exe` | 去 DRM 的 BF4 客户端（build 179547） |
| `dinput8.dll` | 客户端 hook：负责拦截域名解析、`/login/` 源端口绑定、Blaze TCP 中继、SSL 补丁 |
| `BF4Launcher.exe` | 启动器：提供 LSX 3216（Origin auth code）、HTTP 32170/42190 及状态监控 |
| `Documents/Battlefield 4/twinkle` | 游戏内 Battlelog / UI 资源 |

整体调用链路如下：

```text
浏览器 Battlelog / 启动器
        │  /prepare + /launch
        ▼
BF4Launcher ── LSX 3216 ──► bf4_no_drm.exe（Origin SDK 取 auth code）
        │                         │
        │ 管道状态监控            │
        ▼                         ▼
  状态 State_*            dinput8 hook ──► BF4BlazeServer:10040
                                              │
                                              ▼
                                      bf4_server_final:25205 (UDP)
```

实验环境为 Debian sid，主用 Proton Experimental（同时装了 GE-Proton11-16 做对照）。Wine 下最终确定的端口拓扑为：

```text
BF4BlazeServer 监听 127.0.0.2:80 / 443 / 10040 / 10041 / 42127 / 42230
启动器监听         127.0.0.1:3216 (LSX) / 32170 / 42190
hook 监听          127.0.0.1:10040，上游连向 127.0.0.2:10040
host 转发          127.0.0.1:10041 -> 127.0.0.2:10041
host 反代          127.0.0.1:80 -> 127.0.0.2:80（浏览器流程用）
```

其中 `ServerIP=127.0.0.1` 是对外广告地址，`ListenAddress=127.0.0.2` 是实际监听地址，这样 `dinput8.dll` 才能独占 loopback 的 `10040` 端口。

---

## 二、第一关：网络、Hook 与浏览器的连环坑

### 1. EA Nucleus 广告真实域名导致 404

客户端连上 Blaze 拿到 `preAuth` 回复后，立刻去请求 `/connect/auth`，服务端返回 `404`，随后客户端只发 `ping` 不发登录。

对比原作者的 Python 模拟器与 C# 版 `BF4BlazeServer.exe` 发现，C# 版直接照抄了真实 EA 抓包，把三个字段硬编码成了真实地址：

```text
nucleusConnect = https://accounts.ea.com
nucleusProxy   = https://gateway.ea.com
xblTokenUrn    = accounts.ea.com
```

检查启动器的 HTTP 路由后确认它并没有实现 `/connect/auth` 等接口，因此不能把这些地址指到启动器端口。正确解法是对服务端做数据补丁，把这三个值全部改成 `http://127.0.0.1`（或置空），阻止客户端走 EA Web Nucleus 流程。

### 2. `10040` 端口冲突与 `10041` 的误解

日志里能看到 `POST /login/ status=200`，紧接着 `10041` 收到来自 `50000..50002` 的空连接并超时，而游戏本体却用随机临时端口直连 `10040`。

反汇编 `dinput8.dll` 后发现，hook 内部设计了两个中继线程：`proxy2` 监听 `127.0.0.1:10040` 等游戏连入，`proxy1` 绑定 `/login/` 返回的 `500xx` 作为源端口连向 `<BlazeIP>:10041`。因为 `BF4BlazeServer` 默认监听 `0.0.0.0:10040`，直接把 `proxy2` 挤死了。

此外，反汇编 `BF4BlazeServer.exe` 的 `getUserSessionFromAuth` 后还发现一个关键细节：**只要客户端发来的 Blaze 包里 `AUTH` 字段非空，服务端就会直接跳过 50000–58000 源端口字典校验**，源端口映射只是 `AUTH` 为空时的兜底机制。

最终方案：让服务端只监听 `ListenAddress=127.0.0.2`，对外广告 `ServerIP=127.0.0.1`，把 `127.0.0.1:10040` 让给 hook 独占；同时把 hook 的上游目标端口从 `10041` 改为 `10040`（文件偏移 `0x1d6ab`：`0x39 -> 0x38`），专用服务器则通过 host 转发 `127.0.0.1:10041 -> 127.0.0.2:10041`。

### 3. SSL 分支与命令行参数顺序

- **SSL 校验**：`dinput8.dll` 自带的动态特征码扫描对 `179547` 版本客户端匹配失败，静态修改 `bf4_no_drm.exe` 文件偏移 `0x6c94ab`，将 `0x85` 改为 `0x84`（`jne -> je`），即可跳过 SSL 校验。
- **参数顺序**：`dinput8.dll` 解析命令行时用 `strncpy(..., 500)` 往间隔 `0x30` 字节的缓冲区写入参数。如果 `-authCode` 出现在 `-blazeIP` 后面，会越界把 `-blazeIP` 冲成空。因此启动命令里 **`-blazeIP` 必须放在最后一个参数**。

### 4. 浏览器跨域拦截（CORS）

Battlelog 页面在 `127.0.0.2`，而启动器 HTTP 接口在 `127.0.0.1:32170`。浏览器跨主机请求本地接口会触发跨域限制并报错：

```text
BF4Launcher.exe is not running. Start it and try again. (launcher_unavailable)
```

在宿主机加一个轻量的 HTTP 反向代理（`127.0.0.1:80 -> 127.0.0.2:80`），并在转发 `/prepare` 响应时顺手把 `-blazeIP 127.0.0.1` 改写成 `127.0.0.2`（避免 hook 自己连自己），浏览器即可正常拉起游戏。如果跳过浏览器直接走脚本，逻辑也很简单：

```python
# C# /prepare -> launcher /launch
plan = POST http://127.0.0.2/bf4/en/launcher/prepare/
cmd  = plan["commandLine"]
cmd  = re.sub(r'-blazeIP\s+"[^"]*"\s*', '', cmd) + ' -blazeIP "127.0.0.2"'
POST http://127.0.0.1:32170/launch {"commandLine": cmd}
```

---

## 三、第二关：黑屏加载与客户端原生状态机

解决完网络和 hook 层后，问题进入了最硬核的深水区：客户端依然只发 `preAuth` + `ping`，永远不发 `AuthenticationComponent::login`，画面一直黑屏加载，启动器也死死停在 `State_NotLoggedIn State_ConnectToGameId 0`。

![卡在黑屏加载界面](./images/black-loading.png)

![启动器停在 State_NotLoggedIn](./images/launcher.png)

顺便排除了渲染/媒体库干扰：虽然 Proton Experimental 的 GStreamer `libgstlibav.so` 缺 `libavfilter.so.7`，但换用 GE-Proton11-16 依然黑屏，说明问题不在解码器，而在登录状态机。这一阶段我们先后推翻了两个“看起来很像根因”的假设。

### 纠偏 1：`doLogin` 根本不是登录动作

在 Ghidra 里搜索字符串，很容易定位到 `onBeginOnlineFlow` 的处理函数 `0x14023DFC0`，其中有一段非常诱人的分支：

```c
if (state->byte_0x30 != 0) {
    dispatch("doLogin");
    state->byte_0x30 = 0;
} else {
    dispatch("onLoggedIn");
}
```

因为 `state+0x30` 始终为 0，每次都会走进空的 `onLoggedIn`。起初我们尝试打补丁强制走 `doLogin`，但实测毫无反应。回头翻查状态机注册表才发现，`doLogin` 根本不是函数调用，而只是一个**状态转移 key**，且全程序里只注册了一条规则：

```text
State_GameLeaving --(doLogin)--> State_NotLoggedIn
```

在 `State_NotLoggedIn` 状态下派发 `doLogin`，状态机表里根本查不到转移目标，纯粹是空操作（no-op）。

顺着 `State_NotLoggedIn` 的虚表找到它的 `onEnter`（`0x14023DC90`），这才摸到真入口：

1. **Mode_Online 补丁**：当 provider 为 `"sp"`（Sparta/Battlelog）时，`onEnter` 会把模式设为 `1`（`Mode_SilentOnline`），只走本地静默路径，不触发 Origin/LSX 认证：
   ```asm
   C7 40 2C 01 00 00 00    movl $1, 0x2c(%rax)   ; Mode_SilentOnline
   ```
   将文件偏移 `0x23D30E` 从 `01` 改为 `02`（`Mode_Online`），才能拉起真正的在线流（`0x140DDB4F0`）。
2. **Sparta UI gates**：在 Sparta UI 初始化路径（`0x140137D10`）前面还卡着两个条件跳转，需要一并 NOP 掉：
   ```text
   0x1373A4: 0F 84 CF 00 00 00 -> 90 90 90 90 90 90
   0x1373B2: 0F 85 C1 00 00 00 -> 90 90 90 90 90 90
   ```

### 纠偏 2：`preAuth` 里的“可疑差异”并非阻塞点

对比 Python 模拟器，C# 服务端在 `preAuth` 里还有两处明显差异：

- `bytevaultSecure`：C# 发 `"true"`，Python 发 `"false"`；
- QOSS 的 4 字节 tag：C# 发 `PSA\0`、`PSP\0`、`SNA\0`、`LNP\0`（第 4 字节为 NUL），Python 发 `"PSA "` 等（第 4 字节为空格）。

修正 `bytevaultSecure` 时要注意，`.data` 段里的 `"true"` 字符串被布尔解析器等其他逻辑共享，直接改字符串内存会把服务端搞崩，必须修改调用处的 `lea rdx, [...]` 偏移，让它指向二进制里原本就存在的 `"false"`。

修完这两处后包结构确实更规范了，但客户端依然不发登录——证明它们虽然是 C# 端的真实 bug，却不是卡住登录的根因。

---

## 四、第三关：为什么 3216 端口零流量？Origin SDK 的两道门

同时打上 `Mode_Online` 和两个 Sparta gate 补丁后，用 gdb 下硬件断点测试：

- `0x140DDB4F0`（online flow start）：命中
- `0x140DDB5A5`（LSX 配置构建）：命中
- `0x140DE13B0`（`OriginSDK::CreateInitialise`）：命中

然而用 `ss` 和抓包工具看 `127.0.0.1:3216`，**一个 TCP 包都没有**。

一开始我们怀疑客户端和启动器之间是不是走了 `\\.\pipe\warsaw_snowroller` 命名管道，或者 Wine 的 IPv6 `[::1]` 转发有问题。经过双向证伪后排除了这个猜测：

- `BF4Launcher.exe` 里根本没有 `snowroller` 命令逻辑，`GetAuthCode` 模板明明白白放在 LSX 3216 的 XML 资源里，Python 探针连 `127.0.0.1:3216` 也能立刻收到标准的 EALS `<Challenge .../>`；
- `bf4_no_drm.exe` 里的 `\\.\pipe\warsaw_snowroller` 是游戏自己创建的只读状态广播管道，而全游戏唯一的 `connect()` 写死了 IPv4 的 `127.0.0.1:3216`。

既然一定会连 `3216`，那问题只能出在 `OriginSDK::Initialize` 在 `connect()` 之前就默默退出了。逐行反汇编 `OriginSDK::Initialize`，果然发现了**两道环境门**：

1. **Gate 1**：读取注册表 `HKLM\SOFTWARE\Wow6432Node\Origin\ClientPath`，为空则直接返回错误 `0xA0020008`，跳过后续联网流程；
2. **Gate 2**：检查 Origin 进程是否在运行；如果没在运行，就调用 `CreateProcessW(ClientPath, ...)`，失败则返回 `0xA0020000` 并退出。

查看 `BF4Launcher.exe` 往 Wine 注册表里写入的值：

```ini
"ClientPath"="C:\\Windows\\System32\\sdiagnhost.exe"
```

在真 Windows 上，`sdiagnhost.exe` 是自带的系统诊断宿主程序，启动器用它充当“Origin 已安装”的良性占位符。但在 **Wine/Proton prefix 里根本没有 `sdiagnhost.exe`**，`CreateProcessW` 必然失败，导致 `OriginSDK::Initialize` 在发起 TCP 连接前就安静退出。

解决方法非常简单：在游戏对应的 Wine prefix 里用内置的 `hostname.exe` 冒充 `sdiagnhost.exe`，并确认注册表指向它：

```bash
cp -L ~/Games/ea-app/pfx/drive_c/windows/system32/hostname.exe \
      ~/Games/ea-app/pfx/drive_c/windows/system32/sdiagnhost.exe

wine reg add 'HKLM\SOFTWARE\Wow6432Node\Origin' /v ClientPath \
  /t REG_SZ /d 'C:\Windows\System32\sdiagnhost.exe' /f
```

再次启动游戏：客户端顺利通过两道门，成功 `connect(127.0.0.1:3216)` 完成 EALS Challenge/Response 握手拿到 `AuthCode`，随后发出 Blaze 登录，启动器状态跳到 `State_Game`，专用服务器输出 `Connected players: 1`，画面终于进入第一人称战场！

---

## 五、第四关：进服了，但一个 Bot 都没有——手写 `cabinet.dll` 解压导航包

进服成功不代表就能打人机。服务器里一直只有 `Connected players: 1`，bot 一个都不生成，服务端 hook 日志里不断报错：

```text
map_profile_loaded ... ready=0 foot_nodes=0 foot_error=navigation decompressor unavailable
missing_graph=pause_bots
```

导航图加载失败，bot 就会被暂停。这一层卡了很久，因为它是由**三个问题叠在一起**造成的。

### 1. Wine 给不了的解压器

服务端 hook 调用 Windows Compression API 来解压 `navigation.bf4pack`：
- 算法为 `COMPRESS_ALGORITHM_XPRESS_HUFF = 4`；
- 接口为 `Cabinet.dll!CreateDecompressor / Decompress / CloseDecompressor`。

而 Wine 的现状是：
1. 自带的 `cabinet.dll` 只有传统 CAB 接口，**没有 Compression API**；
2. 微软原版 `cabinet.dll` 又静态导入了 `ntdll!RtlDecompressBufferEx`，Wine 的 `ntdll` 只有 `RtlDecompressBuffer`，**DLL 直接装载失败**。即便把导入名原地改成 `RtlDecompressBuffer`，Wine 也不认 `XPRESS_HUFF`，直接返回 `STATUS_NOT_SUPPORTED (0xC000025F)`。

### 2. 一个反直觉的返回值

服务端 hook 加了 Themida 壳，静态反汇编没有意义。从运行中进程 dump 出解密后的代码，顺着报错字符串找到调用点：

```asm
mov  ecx, 4            ; XPRESS_HUFF
xor  edx, edx
lea  r8, [rax+0x20]    ; &handle
call CreateDecompressor
test eax, eax
je   <navigation decompressor unavailable>
```

微软文档里 `CreateDecompressor` 成功是返回 `0`（`S_OK`），但这个 hook **把返回 0 当成了失败**，必须返回非 0 才会继续往下走！

### 3. 自建 `cabinet.dll` 替身与 XPRESS_HUFF 解码器

最终方案是自己写一个 `cabinet.dll` 替身：

- 导出 Compression API，并把 `Decompress` 放在序号 **43**（hook 是按序号静态导入的）；
- 顺带导出传统 cabinet 的序号与 `DllGetVersion`，保证能力探测通过；
- `CreateDecompressor` 返回 `1`；
- 内置完整的 `[MS-XCA]` `XPRESS_HUFF`（LZ77 + Huffman）解码器。

通过抓包 hook 传入的参数发现，`Decompress` 收到的缓冲区并不是裸流，而是 **28 字节条目前缀 + XPRESS_HUFF 流**（且前缀字段并不完全固定），外层还有 mod 自己的容器逻辑。因此解码策略定为：**先按 `+28` 偏移解压，要求输出长度精确等于调用方给的 `out_size`，不满足再退回按 `+0` 解压**。

按 `+28` 解出来的开头正是：

```text
BF4NAV 1 XP0_Metro ConquestLarge0 81479 339852
```

其中 `81479` 刚好对应 hook 日志里的 `foot_nodes`。实现解码器时还踩了四个典型坑：
1. **码长为 0 的符号不能参与 canonical code 移位**，否则所有码字整体偏移；
2. 长码的 first-code 不能直接当符号表下标，需要用累计下标或直接建 $2^{15}$ 查表；
3. `length == 15` 的扩展长度是从**字节流**读取的，容易和位缓冲打架，必须严格对齐补位时机；
4. 先 `+28` 精确匹配长度，失败再回退 `+0`。

最后拿 `dissect.util` 的参考实现逐字节对拍，11,266,401 字节完全一致。重启服务器后：

```text
CreateDecompressor algorithm=4
Decompress alg=4 in=4628947 out=11266401 skip=28 ok=1 written=11266401
```

RCON `serverInfo` 瞬间从 `1/66` 跳到 `63/66`，客户端进入后达到 `64/66`。部署界面全是 bot 的名字，进游戏没走两步就被 bot 打死了——这次是真的跑起来了！

![部署界面全是 bot](./images/bots.png)

![刚进游戏就被 bot 击杀](./images/killed-by-bot.png)

---

## 六、顺手撸了个中文网页管理后台

进服成功后，日常操作最烦的反而是要同时盯着三个英文窗口：`BF4Launcher.exe` 的页签、`BF4 Backend Emulator` 的日志、以及专用服务器的 `IN_GAME / Connected players`。不仅没有中文，改地图和调人机数量也很不顺手。

于是补了一个本地中文网页后台 `bf4_manager.py`，只监听 `127.0.0.1:8090`，把配置文件和进程管理包成了一层直观界面：

- **状态卡**：实时显示后端、专用服务器、游戏本体状态、在线人数与当前地图；
- **服务控制**：一键启动全套服务、启动客户端、重启专用服务器、全部停止/重启；
- **地图轮换**：勾选地图、选择 `ConquestLarge0` / `AirSuperiority0` 等模式与局数，保存后自动重启生效；
- **人数与机器人设置**：服务器名、最大人数、开局人数、机器人数量与上限、友伤、占点、载具开关；
- **日志面板**：直接在浏览器里查看专用服务器运行时日志和后端 Blaze/HTTP 日志。

（注：保存地图或人数设置会重启专用服务器导致当前对局断开；如果想保留当前战局，直接在游戏聊天框输入 `!setbot <数量>` 即可。）

![自建中文管理后台](./images/manager.png)

---

## 七、完整补丁、配置清单与启动顺序

### 二进制补丁清单

**客户端 `bf4_no_drm.exe`**：

| 文件偏移 | 原值 | 新值 | 作用 |
|---|---|---|---|
| `0x6c94ab` | `85` | `84` | 跳过 SSL 校验分支 |
| `0x23D30E` | `01` | `02` | `Mode_SilentOnline -> Mode_Online` |
| `0x1373A4` | `0F 84 CF 00 00 00` | `90 90 90 90 90 90` | NOP Sparta gate 1 |
| `0x1373B2` | `0F 85 C1 00 00 00` | `90 90 90 90 90 90` | NOP Sparta gate 2 |

**客户端 hook `dinput8.dll`**：

| 文件偏移 | 原值 | 新值 | 作用 |
|---|---|---|---|
| `0x1d6ab` | `0x39` | `0x38` | 将上游 Blaze 端口从 `10041` 改为 `10040` |

**服务端 `BF4BlazeServer.exe`**：
- `nucleusConnect` / `nucleusProxy` / `xblTokenUrn` → `http://127.0.0.1`
- `bytevaultSecure` → `false`
- QOSS tag `PSA\0` 等 → `"PSA "` 等（第 4 字节 NUL 改空格）

### 关键配置

`Server/config.txt`：

```ini
ServerIP=127.0.0.1
ListenAddress=127.0.0.2
ClientPort=10040
BlazeServerPort=10041
```

游戏根目录 `config.txt`：

```ini
BlazeIP=127.0.0.2
BattlelogUrl=http://127.0.0.1/bf4/en/
```

启动器 `config.txt`：

```ini
BlazeIP=127.0.0.2
UserId=<本地账号>
AuthCode=<本地账号>
BattlelogUrl=http://127.0.0.1:80/
```

### 启动顺序与已知问题

1. 启动 `BF4BlazeServer.exe`（监听 `127.0.0.2`）。
2. 启动 `bf4_server_final.exe`（`-blazeIP 127.0.0.2`），等待进入 `IN_GAME`。
3. 开启宿主机端口转发 `127.0.0.1:10041 -> 127.0.0.2:10041`（浏览器模式需同时开启 `80` 端口反代）。
4. 启动 `BF4Launcher.exe`（LSX 3216）。
5. 通过 `/prepare` + `/launch` 启动客户端，确保命令行中 `-blazeIP 127.0.0.2` 位于末尾。
6. 进服进入 `State_Game` 后，聊天框输入 `!setbot 63`（或通过网页后台预设）。

**已知问题**：
- mod 本身存在少量随机崩溃（作者更新日志亦有提及），Wine 下偶尔在切窗口或动态增减 bots 时闪退，重开即可；
- bot 的寻路与部分行为不完善属于 mod 本身特性，并非 Wine 引起；
- Proton Experimental 下 GStreamer 缺 `libavfilter.so.7` 会打印视频解码警告，不影响正常进服游玩。

---

## 结语

回顾整趟折腾，真正难的并不是某一个具体的偏移量，而是把 **网络拓扑 → 协议层 → 客户端原生状态机 → Wine 环境门 → 系统 DLL 替身** 一层层剥开：

1. 先让 Blaze 连接顺利抵达服务端；
2. 阻止 `preAuth` 把客户端带进 EA Nucleus；
3. 修正客户端状态机走 `Mode_Online`；
4. 补齐 Wine 环境门让 Origin SDK 连上 LSX 3216 拿到 `AuthCode`；
5. 最后用自建 `cabinet.dll` 解决 `XPRESS_HUFF` 导航解压，让 bot 真正跑起来。

只要坚持“先只读取证、再用最小可逆实验推翻错误假设”，哪怕是五个进程互相耦合的黑盒系统，也能在 Linux 上一步步啃下来。
