# SC 日志分析器 · Star Citizen Log Analyzer

把《星际公民》的 `Game.log` 整理成中文时间线，查飞船损毁、任务进度、购物回执和断线记录。内置离线词库，英文日志也能用中文搜索。

**[下载 Windows x64 便携版](https://github.com/Walkersifolia/SC-Log-Analyzer/releases/latest/download/SC-Log-Analyzer.exe)**　·　[版本说明](https://github.com/Walkersifolia/SC-Log-Analyzer/releases/latest)　·　[反馈问题](https://github.com/Walkersifolia/SC-Log-Analyzer/issues)

![SC 日志分析器：会话概览、事件分类和游戏时间线](docs/timeline.png)

## 开始使用

1. 下载 `SC-Log-Analyzer.exe`，双击运行。支持 Windows 10 / 11 x64，若提示缺少 WebView2，请安装 [WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)。
2. 程序会自动打开并跟随当前日志。左上角可切换 LIVE、PTU 等分支，也可以直接拖入日志文件。
3. 点击顶部的**当前日志**查看历史归档。用**事件摘要**浏览分组，切到**逐条明细**查看每次操作。

## 复盘事故

选中**致命碰撞、载具损毁或角色死亡**，在「事故复盘」中查看碰撞部位、相对速率、损毁来源和同船死亡记录。时间线以解体为零点，精确到毫秒。

- 点关联事件跳转，点当前事件或行号查看原文，按 `Esc` 逐步返回。
- 点**看上下文**查看事发前两分钟到后三十秒的记录。
- 点**复制事故摘要**分享型号、相对时间和事故经过。同一来源的多辆载具会列出数量、时间跨度和型号分布，死亡记录标明关联的载具。

| 游戏记录 | 时间线显示 |
| --- | --- |
| `0 → 1` | 载具瘫痪（软死亡） |
| `0 → 2` | 直接解体 |
| `1 → 2` | 瘫痪后解体 |

## 搜索示例

| 想查什么 | 搜索内容 |
| --- | --- |
| 战斗中损毁的 STV | `载具:STV 原因:Combat` |
| 先瘫痪后解体的载具 | `损毁状态:瘫痪后解体` |
| 安防系统击毁记录 | `来源:安防` |
| 擅闯通知 | `罪名:擅闯` |
| 指定地点的碰撞 | `类别:致命碰撞 地点:"Crystal Rock"` |
| 新巴贝奇的库存记录 | `类别:本地库存 地点:新巴贝奇` |
| 成功的购物记录 | `类别:购物交易 结果:成功` |
| 断线错误码 | `错误码:30028` |

用空格组合条件，双引号匹配短语。`:` 表示包含，`=` 表示精确匹配。点**筛选**可限定时间、类别或只看与自己有关的事件。

## 快捷键与分享

| 快捷键 | 操作 | 快捷键 | 操作 |
| --- | --- | --- | --- |
| `Ctrl+O` | 打开日志 | `Ctrl+F` | 搜索 |
| `F3` / `Shift+F3` | 下一个 / 上一个结果 | `Ctrl+G` | 跳至原文行 |
| `F5` | 刷新 | `Esc` | 返回或收起详情 |
| `End` | 回到最新记录 | `F1` | 关于与更新 |

可复制或导出单条、整组或当前结果，支持 TXT、CSV、JSON。勾选**分享摘要**可隐藏角色名和 ID。

## 更新软件

按 `F1` → **立即检查**，查看更新内容，点击**更新并重启**。也可以开启启动时自动检查。

v1.2.1 及更早版本请先退出程序，下载新版替换原文件。

## 从源码构建

Windows x64，.NET 10 SDK、Python 3.10+。运行测试另需 Node.js 22+。

```powershell
node --test "tests/*.test.js"
dotnet run --project tests/release/ReleaseChecks.csproj --artifacts-path .local/release-tests
python tools/build.py
```

输出：`dist/SC日志分析器.exe`

许可证：[MIT](LICENSE)
