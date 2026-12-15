# 青简 v0.5.1

> 一卷青简，半窗清风。

「青简」是一款水墨风格小说阅读器。青简即古人写字的竹简，展开青简如展卷读书，支持 **EPUB / PDF / TXT**。v0.4.0 在基础功能完善后完成水墨页面美化，v0.4.1 定名为「青简」：宣纸底色、墨色层次、印章朱红点缀、青灰黛色辅助，远山云雾以 CSS 渐变与内联 SVG 绘制（无外部资源，单文件预览离线可用）；书架品牌为朱红印章 Logo + 小篆大字（v0.4.2 起名称与图标改用小篆字形，见下），书籍卡片做线装书式样（竖排书名封面、书脊线、墨线进度带朱红印点），阅读工具栏/目录/搜索/设置面板统一宣纸质感。三主题重新诠释为**宣纸**（米纸墨字）/ **青瓷**（淡青绿纸面）/ **墨夜**（深墨底月白字），主题按钮与之对应；标题用系统楷体字体栈（KaiTi/STKaiti/楷体），不外链字体；品牌名「青简」本身用小篆字形 SVG 路径呈现。应用图标为印章风小篆「青簡」白字朱红印面（源文件 `public/icon.svg`，已生成 `public/icon.png` 及 Android 各密度启动图标）。一套共享 Web 核心代码，三个平台共用：

| 平台 | 技术 | 状态（v0.5.1） |
|---|---|---|
| Web / 单文件预览 | Vite + 原生 JS/CSS | ✅ 已构建并验证，可直接打开查阅 |
| Windows | Electron + electron-builder | ⚙️ 工程与打包配置就绪，需在 Windows（或带 Wine 的环境）执行打包生成 .exe |
| Android | Capacitor 7 | ⚙️ Android 工程已生成（`android/`），需 JDK 17+ / Android Studio 编译 .apk |

> 架构选择理由：阅读器逻辑（解析、书架、排版、进度）只写一份，Electron 与 Capacitor 只是壳，
> 后续优化功能三端同步生效；原生 JS 无框架依赖，体积小、启动快，单文件预览也容易内联。

> **小篆字形说明（v0.4.2）**：软件名与图标中的「青简」使用小篆字形。小篆无简体「简」，故取繁体「簡」的小篆写法，显示为「青簡」；软件名的纯文本（窗口标题、应用名等）仍为「青简」。字形源自开源小篆字体
> [Chine-Culture Xiaozhuan](https://chine-culture.com/en/chinese-language/resources/open-source-and-free-chinese-fonts)
> （SIL Open Font License 1.1，其字形源于 Wikimedia Commons 的 Ancient Chinese Characters 公版项目），
> 仅取「青」「簡」两字转成 SVG 路径内嵌（图标、书架印章 Logo、品牌大字、favicon），不打包字体文件、零字体依赖，单文件预览离线可用。副句等其余文字仍用楷体，保证可读性。

## 功能清单（v0.5.1）

- **书架**：导入 EPUB/PDF/TXT（文件选择多选 + 拖拽到页面），显示封面、书名、作者、格式、章节/页数、阅读进度；可删除（进度与书签一并清理）；点击继续阅读。书籍文件与进度存 IndexedDB，刷新/重启后保留。内置一本自创示例小说《灯塔与信》，打开即可体验。
- **TXT**：自动识别 UTF-8 / UTF-16 / GB18030（兼容 GBK）编码；按「第一章」「第123回」「Chapter 1」「楔子/尾声/番外」等中文常见标题自动分章并生成目录；无章节时按约 6000 字自动分段。
- **EPUB**：解析 `container.xml` → OPF 元数据/manifest/spine → EPUB3 nav 或 NCX 目录；按 spine 顺序渲染章节，内部图片转 blob URL 显示，内部链接可跳转章节/锚点；清理 `<script>`、事件属性、`javascript:` 链接等防脚本注入；提取封面显示在书架。
- **EPUB 书内排版样式（v0.3 新增）**：加载书自带 CSS（章节 `<link>` 样式表 + 内联 `<style>` + 元素内联 style，`@import` 内部样式表递归内联并防循环），作用域隔离到正文容器——选择器统一加前缀、`html/body/:root` 映射到容器、`@media/@supports` 递归处理、`@font-face` 字体与 `@keyframes` 改名防冲突、字体/背景图等 `url()` 资源换成 blob URL；远程样式表/图片/字体一律拦截（防外联追踪），`expression()` 等危险声明剔除，`position:fixed` 改为 `absolute` 不遮挡界面。设置里有开关「使用 EPUB 书内排版样式」（默认开），关闭即回到统一排版。字号优先级：书内 `font-size` 的绝对 px/pt 会换算为 em（16px 为基准），所以字号滑杆作为基准字号时书内字号层级整体缩放、仍然可调；书内颜色/背景在夜间主题下可能与主题不协调，可关掉书内样式。固定版式（fixed-layout / pre-paginated）EPUB 按页面 viewport 尺寸整体缩放适配阅读区宽度并给出提示（字号调节对固定版式影响有限）。
- **PDF**：pdfjs-dist canvas 渲染；上一页/下一页、输入页码跳页、缩放（50%–300%）；支持 PDF outline 目录（若文件带书签）；记住页码。键盘 ← → 翻页。
- **PDF 选字（v0.3 新增）**：canvas 上叠加 pdf.js TextLayer 文本层，可拖选文字并复制；拖选/滑动不会误触发点击翻页（沿用防误触逻辑）。扫描版 PDF 没有文本层，仍可正常翻页阅读，但不能选字/搜索。
- **全文搜索（v0.3 新增）**：阅读工具栏「搜索」或 Ctrl/Cmd+F 打开应用内搜索（TXT/EPUB/PDF 统一入口），搜索全书并列出结果（章节名/页码 + 上下文片段，关键词高亮），点击跳转到对应章节/页并高亮定位命中处；支持上一个/下一个命中与计数（回车跳下一个）、区分大小写选项、「清除高亮」按钮；高亮在跳转后保留。大书分批异步搜索并显示进度，结果上限 500 处并会提示。PDF 搜索遍历各页文本层，命中在页面上直接高亮。
- **书签（v0.3 新增，本地）**：阅读时点工具栏「书签」或 Ctrl/Cmd+D（Ctrl/Cmd+B 亦可）一键添加，记录章节/页码、页首字符偏移锚点、进度百分比、时间，并自动摘录当前页可见文本片段；「目录」抽屉里有「目录 / 书签」双 tab，书签可点击跳转、可编辑备注、可删除；持久化到 IndexedDB，删书时一并清理。书签仅存本机（云同步已按需求决定暂不做）。
- **真分页 + 点击翻页（v0.3.1）**：TXT/EPUB 按**当前窗口大小**分页——一章被切成多页，每页恰好填满阅读窗口，页内无纵向滚动条、无需滑动、底部不出现半行截断（CSS 多栏分栏，翻页横向平移一页）。点页面**右侧**下一页、**左侧**上一页、**中间**显示/隐藏工具栏；左右滑动、滚轮、键盘 ← → / PageUp / PageDown 同样翻页。翻到本章最后一页再点右侧进入下一章第一页，章首点左侧回到上一章最后一页，全书首/末页有提示。窗口缩放、改字号/行距/页宽/字体/主题、切换 EPUB 书内样式后自动重新分页，并以当前页首字为锚点保持阅读位置（不跳回章首）。右下角常显「本章第 x/y 页 · 进度%」（工具栏隐藏时也不遮挡正文），底栏另有章节与页码信息。大图片自动缩放至不超过一页，宽表格/代码块不撑破页面；固定版式 EPUB 整页缩放适配窗口宽高。PDF 默认整页适配窗口（宽高同时受限），无需滑动即可看全，主动放大后才滚动查看。点击链接/按钮、拖选文字（含 PDF 选字）、搜索/书签/设置面板打开时都不会误翻页；底栏「上一章/下一章」保留为辅助。
- **直观字号（v0.2）**：设置面板里字号以大字数值（如「20 px」）显示，配 A− / A＋ 步进按钮、14–32px 滑杆（带小/大端点与刻度标注）和实时预览句（按当前字号/字体/行距渲染，拖动即时变化）；阅读工具栏的设置按钮只显示「设置」二字（v0.3.1 按反馈精简），字号数值在设置面板内大字显示。
- **阅读体验**：目录抽屉、行距/页宽/字体（宋体/黑体/楷体/系统）调节、白天/护眼/夜间三主题；设置持久化；每本书阅读位置持久化（章节 + 页首字符偏移锚点/章内比例，PDF 为页码；旧版滚动进度自动迁移换算）。
- **界面（v0.4 水墨美化）**：全中文，适配桌面宽屏与手机窄屏（搜索面板窄屏跳转后自动收起）；面板淡入如墨晕开，尊重 `prefers-reduced-motion`；装饰层不占布局、不挡点击翻页。
- **墨竹诗书装饰（v0.5 新增）**：书架空白处加入手绘感内联 SVG 水墨装饰——右侧墨竹（竹竿竹节+竹叶、浓淡墨色层次）配竖排诗句题字「竹深树密虫鸣处，时有微凉不是风」（杨万里）与朱红小印，左下梅枝一角与远山呼应；空书架有墨竹与展开书卷；阅读页角落极淡墨竹叶影/梅枝（不干扰正文），目录/搜索/设置面板底部淡墨竹影。全部内联 SVG、无外部资源，颜色随三主题自适应（墨夜下为淡青灰墨影），窄屏自动缩小/隐藏部分装饰；装饰层 `pointer-events:none`，不占布局、不影响真分页与点击翻页。书籍卡片底部元信息（格式印章/章节数/进度状态）横向排布不逐字换行，窄屏整齐折行。
- **仿真翻页（v0.5 新增，v0.5.1 放慢柔化）**：点击/滑动/滚轮/键盘翻页时，纸页以书脊（左边缘）为轴 3D 翻转：下一页克隆当前页为活页翻走、露出目标页，上一页把目标页从书脊左侧翻回落页；纸背带淡淡透字与纸纹；页内、跨章、PDF（canvas 快照）均适用。v0.5.1 按实测反馈调优——默认时长由约 560ms 放慢到 **900ms「舒缓」**，角度曲线起手轻缓加速、中段顺畅、落页前减速并带极轻微落定感；活页横向分 5 条链式弯曲，纸面成弧、页尖滞后，不再像硬板绕轴转；书脊处为宽幅柔和的弧形明暗渐显渐隐，底层新页有受光高光带缓缓扫过，页尖边缘带细微高光（墨夜主题下阴影/高光自动收敛）。设置里有开关「仿真翻页」（默认开）与**翻页速度三档：舒缓 900ms（默认）/ 适中 650ms / 明快 450ms**，选择持久化，关闭仿真则平移翻页；快速连点排队或打断落页再翻（排队阈值随速度档缩放），不错页、不残留覆盖层；搜索/书签/目录跳转直接到位不用动画；系统开启「减少动态效果」（`prefers-reduced-motion`）时自动停用，PDF 主动放大时也不仿真。

## 快速查阅（无需安装）

- **单文件预览**：直接双击打开 `novel-reader-preview.html`（交付文件，约 1.9 MB，含 PDF 引擎）。
  注意：部分浏览器在 `file://` 下禁用 IndexedDB，此时页面会给出提示，书架/书签刷新后不保留；
  想要完整持久化，请用下面的本地服务器方式或安装版。
- **本地服务器**：在项目目录执行 `npm install && npm run build && npm run preview`，浏览器打开提示的地址。

## 本地开发

环境要求：Node.js 18+（开发验证用 Node 24）。

```bash
npm install        # 安装依赖
npm run dev        # 开发服务器 http://localhost:5173
npm test           # 核心逻辑测试（TXT 分章/GBK、EPUB 解析与书内样式、PDF 加载、真分页/字号、全文搜索）
npm run build      # 构建 Web 版到 dist/
npm run build:preview  # 构建单文件预览到 preview-dist/index.html
npm run preview    # 预览 dist/
```

## Windows 版打包（.exe）

需要：一台 Windows 电脑（推荐），Node.js 18+。在 Linux/macOS 上打 Windows 包需要额外安装 Wine，未经验证。

```bash
npm install
npm run dist:win   # = npm run build && electron-builder --win
```

产物在 `release/` 目录：

- `青简 Setup 0.5.1.exe` — NSIS 安装包（可选择安装目录、创建桌面快捷方式）
- `qing-jian-portable-0.5.1.exe` — 便携版，免安装直接运行

开发调试桌面版：先 `npm run dev`，另开终端 `npm run electron:dev`。

> 说明：当前开发环境无 Wine/Windows，未能实际编译出 .exe；Electron 主进程（`electron/main.cjs`，
> 已启用 `contextIsolation`、禁用 `nodeIntegration`、沙箱模式）与 electron-builder 配置已就绪并通过语法检查。

## Android 版打包（.apk）

需要：JDK 17+、Android Studio（或 Android SDK + 命令行工具）。`android/` 工程已由 Capacitor 生成。

```bash
npm install
npm run android:sync   # 构建 Web 并同步到 android/ 工程
npm run android:open   # 用 Android Studio 打开（需已安装）
```

在 Android Studio 中：等待 Gradle 同步完成 → 菜单 **Build → Build App Bundle(s) / APK(s) → Build APK(s)**，
产物位于 `android/app/build/outputs/apk/debug/`。正式发布需在 Android Studio 里配置签名后打 release 包。

纯命令行（已装 JDK 与 Android SDK 时）：

```bash
npm run android:sync
cd android && ./gradlew assembleDebug   # Windows 下用 gradlew.bat
```

> 说明：当前开发环境无 Java，未能实际编译 .apk；`npx cap add android` 与 `npm run android:sync`
> 已实测成功，Web 资源已同步进 `android/app/src/main/assets/public/`。

## 云端自动打包（GitHub Actions，免装环境）

项目已带 `.github/workflows/build.yml`，不用在自己电脑装 Node / Android Studio，
借 GitHub 的云端机器同时打 Windows 和 Android：

1. 在 GitHub 新建一个仓库（公开或私有均可；私有仓库每月有免费 Actions 分钟数，个人使用足够）。
2. 把本项目**全部文件**上传到仓库根目录（注意包含隐藏的 `.github` 文件夹；
   用网页拖拽上传时确认它也在，或用 git 命令推送）。不要上传 `node_modules/`。
3. 打开仓库的 **Actions** 页 → 左侧选「打包青简 (Windows + Android)」→ **Run workflow**。
4. 等约 5–10 分钟两个任务都变绿，点进这次运行记录，底部 **Artifacts** 里下载：
   - `qing-jian-windows`：内含 `青简 Setup <版本>.exe` 安装包与便携版 exe
   - `qing-jian-android`：内含 `qing-jian-<版本>.apk`（debug 包，可直接装手机）
5. 以后改了代码重新上传，再点一次 Run workflow 即可；推送 `v0.5.1` 这类标签也会自动触发。

说明：产物在 Actions 里保留 30 天；exe 未做代码签名，首次运行 Windows 可能提示
「未知发布者」，点「更多信息 → 仍要运行」；apk 为 debug 签名，自己安装使用没问题，
正式上架应用商店需改 release 签名。

## 项目结构

```
qing-jian/（项目目录名沿用 novel-reader、IndexedDB 名/localStorage 键/appId 均保留不变，避免已有书籍/进度/设置失效）
├── index.html              # 页面骨架（书架/阅读器/目录·书签/搜索/设置）
├── src/
│   ├── main.js             # 应用逻辑：书架、导入、阅读器、搜索、书签、设置、快捷键
│   ├── styles.css          # 水墨样式与三主题（宣纸/青瓷/墨夜）、文本层/搜索高亮、响应式布局
├── public/                 # 小篆印章图标 icon.svg（源文件）/ icon.png（512px）
│   ├── txt.js              # TXT 解码（UTF-8/GB18030）与自动分章
│   ├── epub.js             # EPUB 解析与章节渲染、书内 CSS 加载、固定版式识别
│   ├── css-scope.js        # 书内 CSS 作用域隔离与安全清洗（纯逻辑，可单测）
│   ├── search.js           # 全文搜索纯逻辑（命中查找/分片搜索/PDF 文本映射）
│   ├── pdf.js              # PDF 渲染（pdfjs-dist canvas + TextLayer，worker 内联）
│   ├── paging.js           # 真分页/点击分区/锚点与进度迁移/字号步进纯逻辑（可单测）
│   ├── db.js               # IndexedDB 存储（书籍+文件+进度+书签）
│   └── sample.js           # 内置示例小说（自创短篇）
├── electron/main.cjs       # Windows 桌面壳（安全配置）
├── android/                # Capacitor 生成的 Android 工程
├── capacitor.config.ts     # Capacitor 配置
├── vite.config.js          # Web 构建
├── vite.preview.config.js  # 单文件预览构建
├── tests/test.mjs          # 核心逻辑测试（npm test）
└── package.json            # 脚本与 electron-builder 打包配置
```

## 已知限制（v0.5.1）

- 不支持 DRM/加密书籍（如 Adobe ADEPT、Readium LCP 保护的 EPUB），也暂未做云同步——这两项已按需求决定暂不开发；书籍、进度与书签仅存本机。
- EPUB 书内样式为作用域重写后的近似还原：极少数依赖复杂选择器/脚本的排版可能与原书略有差异；书内远程资源（外链图片/字体/样式表）为防追踪一律拦截；固定版式为整体缩放显示，非逐页仿真。
- PDF 选字/搜索依赖文件自带文本层；扫描版 PDF 无文本层，不能选字与搜索（可正常翻页阅读）。搜索命中若跨多个文本片段拼接，高亮位置为近似定位。
- 真分页基于 CSS 多栏分栏：极少数带复杂浮动/绝对定位的 EPUB 排版分页可能不完美；纯图片页的书签/进度锚点落在下一页首字。
- 全文搜索结果上限 500 处；TXT/EPUB 命中若跨 HTML 元素边界拆分，跳转后可能无法逐字高亮（仍会跳到对应章节）。
- TXT 分章为启发式规则，个别格式特殊的章节标题可能识别不准。
- 单文件预览在部分浏览器 `file://` 下无 IndexedDB 持久化（页面会提示）；正式使用请走本地服务器或安装版。
- 仿真翻页的活页为当前页 DOM 克隆（PDF 为 canvas 快照）：极少数带复杂浮动/动画的 EPUB 章节，活页与原页可能有细微差异；动画实际手感需在真机/浏览器实测，可在设置里关闭。
- Windows .exe 与 Android .apk 尚需在对应环境执行打包命令生成（见上文），本版本未附带编译产物。

## 后续优化方向（待确认）

高亮笔记、听书（TTS）、书架分类与排序、导入进度提示、签名发布等。
