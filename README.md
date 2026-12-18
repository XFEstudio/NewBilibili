# NewBilibili

Windows 桌面端的非官方哔哩哔哩客户端。首页优先展示已关注 UP 主的投稿，默认占比 **75%**。

## 开始使用

从 [GitHub Releases](https://github.com/XFEstudio/NewBilibili/releases/latest) 下载 `NewBilibili-win-x64.zip`，完整解压后，双击 `NewBilibili.exe`。请保留旁边的 `wwwroot` 目录。适用于 Windows x64，需要 [Microsoft Edge WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)。标准包内含 .NET 运行时。应用未做代码签名。

1. 在右上角打开哔哩哔哩官方登录页。游客可以浏览发现、热门和排行，无法获取私人关注动态。
2. 从左下角进入「偏好设置 → 首页推荐」，拖动「关注占比」。支持 0–100%，按方向键可微调。首页会自动应用新的比例。
3. 在「偏好设置」中可快速切换到「只看关注」，也可以按标题或 UP 主昵称屏蔽关键词。
4. 右击卡片或点击更多菜单可隐藏视频、屏蔽 UP 主、加入稍后再看或复制链接。本地屏蔽只影响首页，不会取消关注。

## 推荐规则

- 按时间从视频动态取回已关注作者的原创投稿，过滤转发及无法确认关注关系的条目。发现视频来自站内推荐，排除已标记关注的作者。
- 丢弃非视频卡、带平台推广标记的卡片和带商品附件的动态，按 BV 号去重后再混排。无法自动识别所有未标注的植入广告，站内网页的广告也可能保留。
- 每批 20 条，默认 15 条关注、5 条发现。连续加载时按累计数量四舍五入，拖动滑杆会立即重排已获取的内容。换一批会优先展示最近未显示的投稿。
- 关注投稿较少时会缩短列表以保留比例。没有可用关注投稿时允许用发现视频补充，读取失败时会显示提示。已登录并设为 100% 时永不混入发现。发现不足时可能多显示关注投稿，0% 时只展示发现。
- 推荐偏好按本机账号保存。首次登录会沿用游客设置的比例。账号 Cookie 由独立的 WebView2 配置管理，数据目录为 `%LOCALAPPDATA%\NewBilibili\WebView2`。退出本机登录会清除此配置中的 Cookie，保留本地偏好。

## 浏览和播放

- 顶部导航与窗口标题栏合并。拖动顶部空白区域移动窗口，双击可最大化或还原。右上角有最小化、最大化和关闭按钮。
- 首页、视频搜索、关注投稿、热门、全站排行、历史记录、收藏夹、稍后再看、关注列表均在客户端内浏览。输入 BV 号或标准视频链接可以直达播放页。按 `/` 或 `Ctrl+K` 聚焦搜索框。
- 登录、播放器、弹幕、评论、点赞、投币、收藏操作、消息、直播、番剧、UP 主空间和全部动态使用应用内的哔哩哔哩官方网页。点击「返回客户端」关闭网页并停止播放。支持置顶小窗、网页全屏、前进和后退。按 `F11` 切换网页全屏，按 `Esc` 退出。
- 历史列表显示可识别的普通视频，支持按分 P 和进度继续观看。番剧记录等其他类型可从「站内查看」访问。当前版本未实现离线下载。
- 使用本机客户端直接请求哔哩哔哩。部分接口可能因登录失效、网络、风控或平台变更而不可用。请通过官方页面完成登录和验证，必要时从站内查看原始内容。画质和会员权益由平台决定。

## 从源码构建

需要 Windows、.NET 8 SDK 或更高版本、Node.js 22.12+ 和 npm。在项目根目录的 PowerShell 中运行

```powershell
./build.ps1
```

脚本安装锁定的前端依赖、执行离线测试，构建并打包到 `artifacts/NewBilibili-win-x64.zip`。使用 `-ReuseDependencies` 可复用已有 node_modules。使用 `-FrameworkDependent` 可生成依赖本机 .NET 8 Desktop Runtime 的轻量版。

开发时先构建界面再启动宿主

```powershell
npm --prefix ui ci
npm --prefix ui run build
dotnet run --project src/NewBilibili
```

单独运行测试

```powershell
npm --prefix ui test
dotnet test tests/NewBilibili.Tests
```

`ui/src/feed.ts` 是混排引擎。`src/NewBilibili.Core/Api` 处理数据请求和解析。`src/NewBilibili` 管理两个独立的 WebView2 视图，只有本地打包的界面可调用宿主接口。使用 `NewBilibili.exe --smoke <绝对路径.png>` 可在离屏临时游客环境中实测公开推荐，并保存截图和同名 JSON。该检查需要联网，不会复用个人登录状态。
