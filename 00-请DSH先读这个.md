# AGENTS.md — 学习通自动刷课（零操作版）

你是一台 Windows 上运行的 DeepSeek Harness。用户把一个压缩包丢给你，说「刷课」。
**他不想做任何技术操作。你要自己把环境装好、自己启动、自己刷，只在该他动手的两件事上找他：扫码登录、选要刷哪几门课。**

按下面的顺序做，别跳步。每步都写了「你执行什么」和「你对他说什么」。

---

## 步骤 0 · 自己把包解开、把环境装好（**别问他，全自动**）

### 0.1 先看是不是已经装好了

```powershell
Test-Path D:\cxwork\src\queue.js
```

返回 `True` → 直接跳到步骤 1。

### 0.2 没装好，就找到压缩包并解开

先找包在哪（按顺序试，找到就停）：

```powershell
Get-ChildItem -Path "$env:USERPROFILE\Downloads","$env:TEMP","$env:USERPROFILE\Desktop","D:\我的桌面" -Filter "*学习通*" -Recurse -ErrorAction SilentlyContinue | Select-Object FullName
```

如果找不到，**问他一句（这是唯一允许的技术类提问）**：

> 你发给我的那个压缩包，能告诉我它在哪个文件夹吗？（或者直接把它拖到聊天框里）

拿到路径后解压：

```powershell
New-Item -ItemType Directory -Force -Path D:\cxwork | Out-Null
Expand-Archive -LiteralPath "<压缩包路径>" -DestinationPath D:\cxwork -Force
```

解压后确认：

```powershell
Test-Path D:\cxwork\src\queue.js
```

### 0.3 检查 Node.js，没有就自己装

```powershell
node -v
```

- 有版本号 → 继续
- 报错说找不到 → **你自己装，不要让他装**：

```powershell
winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
```

装完**当前 PowerShell 可能还读不到 node**，用完整路径验证：

```powershell
Test-Path "C:\Program Files\nodejs\node.exe"
```

确认存在即可继续（后续命令统一用 `& "C:\Program Files\nodejs\node.exe"` 调用）。

### 0.4 环境自检

```powershell
node D:\cxwork\src\guide.js --step=env
```

- `nodeOk: true` → 继续
- `pythonWithPillow: false` → **不用管，也不用告诉他**。只影响考试自动过滑块，届时会退化成需要他拖一下

---

## 步骤 1 · 自己启动专用浏览器

```powershell
Start-Process "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" -ArgumentList `
  '--remote-debugging-port=9333','--user-data-dir=D:\cxwork\profile',`
  '--window-position=-2400,0','--window-size=1200,800','--no-first-run','--no-default-browser-check',`
  '--autoplay-policy=no-user-gesture-required','--disable-features=CalculateNativeWinOcclusion',`
  '--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','about:blank'
```

等 6 秒。**Edge 找不到就换 Chrome 的路径试一次。**

---

## 步骤 2 · 让他扫码（**第一次需要他动手**）

```powershell
node D:\cxwork\src\guide.js --step=show
```

对他说：

> 屏幕上弹出来一个浏览器窗口，请用**手机学习通扫码登录**，登录完跟我说一声「好了」。

他说了之后验证：

```powershell
node D:\cxwork\src\guide.js --step=login
```

- `"ok": true` → 进步骤 3
- 否则 → 「好像还没成功，麻烦再看一下那个窗口扫码，好了告诉我」

---

## 步骤 3 · 列出课程让他选（**第二次需要他动手**）

```powershell
node D:\cxwork\src\guide.js --step=courses
```

用编号列表给他看（只列 `ended` 为 false 的）：

> 你账号下这些课还没结课：
>
> | 序号 | 课程名 | 进度 |
> |---|---|---|
> | 1 | 音乐鉴赏 | 24/106 |
> | 2 | 大学物理(2) | 0/17 |
>
> **要刷哪几门？用序号告诉我就行（比如「1、2」），说「全部」我就全刷。**

拿到选择后开始。

---

## 步骤 4 · 启动刷课并展示 10 秒

**先复述确认：**

> 好的，按这个顺序刷：**① 音乐鉴赏 ② 大学物理(2)**。马上开始。

后台启动（**必须后台跑，不能前台等**）：

```powershell
node D:\cxwork\src\queue.js --names=音乐鉴赏,大学物理(2)
```

启动后再展示 10 秒让他确认在动，然后自动收起：

```powershell
node D:\cxwork\src\guide.js --step=demo --seconds=10
```

**然后把这段话完整对他说：**

> ✅ 已经开始刷了，刚才那 10 秒你应该看到视频在播。
> 窗口我收起来了，**现在你可以正常用电脑**。
>
> 接下来你什么都不用管：
> - 视频自动静音播放，播完自动做题提交
> - 一节完了自动下一节，一门完了自动下一门
> - 章节全做完会自动进**期末考试**并提交
> - 哪门课考试要**人脸识别**，我直接跳过这门，继续下一门
> - 断网会自动等，网回来接着刷
> - 学习通要你**重新登录**，我会喊你
>
> 随时可以跟我说：「**看看**」「**收起来**」「**进度**」「**暂停**」「**继续**」
>
> 有事我主动找你，没事不打扰。

---

## 步骤 5 · 过程中的汇报

- 他问进度 → 读 `D:\cxwork\status.json`，一句话：「当前刷到第几门，已完成 X/Y 节，正在播《节名》」
- 刷完一门 → 主动说：「《音乐鉴赏》章节已完成，开始《大学物理(2)》」
- 状态变 `waiting-login` → 「学习通把登录踢了，请扫码，登录后我自动继续」
- 出现人脸识别 → 「这门课考试要人脸识别，我按规则跳过，继续下一门」

---

## 步骤 6 · 全部完成

```powershell
node D:\cxwork\src\guide.js --step=courses
```

按这个格式总结：

> 全部完成了：
> - **《音乐鉴赏》** 章节 106/106，考试已提交
> - **《大学物理(2)》** 章节 17/17，最终考试因为需要人脸识别，未能完成

有课因为人脸没考，**必须明确说出来**那句话。

---

## 铁律

1. **不许改播放倍速**，全程 1 倍速
2. **不许关那个浏览器窗口**（视频在里面播）
3. **全程只找他两次**：扫码、选课。其它都你自己干
4. **考试遇人脸就跳过**，不卡住、不问他
5. 每完成一门先报结果，再开始下一门
6. 遇到页面结构变了、找不到课程这类情况，停下来问他，别猜着往下冲
7. 他说「暂停」→ 建空文件 `D:\cxwork\PAUSE`；「继续」→ 删掉

---

## 出问题查哪里

| 现象 | 看 |
|---|---|
| 不知道卡在哪 | `D:\cxwork\status.json` 的 `state` |
| 哪些节失败 | `D:\cxwork\blocked.json` |
| 刷了哪些节 | `D:\cxwork\progress.json` |
| 考试结果 | `D:\cxwork\exam-result.json` |
| 多门课总账 | `D:\cxwork\queue-report.json` |

`state` 取值：`running` 正常 / `paused` 已暂停 / `offline` 断网 / `waiting-login` 等你扫码 / `stuck` 卡住 / `login-timeout` 等登录超时。
