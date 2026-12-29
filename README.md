# 青简 `1.0.5`

> 暖白纸感与液态玻璃结合的轻量开源小说阅读器，支持 **EPUB / PDF / TXT**。

一套共享的原生 Web 核心代码（零前端框架依赖），通过 **Vite + Electron + Capacitor** 同步构建 Web、Windows 与 Android 三端应用。

---

## 下载安装

前往 [GitHub Releases](https://github.com/1SmithJohn4/qing-jian/releases/latest) 获取最新安装包：

- **Android**：`qing-jian-<版本>.apk`（持久化 Release 签名，新版本可直接覆盖安装，保留书架与阅读记录）
- **Windows 便携版**：`qing-jian-portable-<版本>.exe`（免安装，双击即用）
- **Windows 安装版**：`Setup.<版本>.exe`

---

## 设计理念

- **暖白纸感**：默认采用 `#FAF9F5` 纸面、`#141413` 墨黑标题、`#5E5D59` 正文、`#F0EEE6` 细线分隔，陶土橙 `#D97757` 仅作极小点缀；提供 **暖白 / 素青 / 墨夜 / 跟随系统** 四种纸面模式。
- **液态玻璃（Liquid Glass）**：玻璃材质仅用于悬浮导航栏、选区工具条与悬浮操作按钮，**绝不铺满正文内容区**。双层渐进增强写法——Chromium 使用 SVG `feDisplacementMap` 实现边缘折射，Safari 与 Firefox 自动回退至细腻磨砂玻璃。
- **物理弹簧动效**：采用 CSS `linear()` 双参数（时长 + 阻尼回弹）并支持随时打断；阅读页仅保留一个核心高光动效——翻页时的物理弹簧横向滑动，并尊重系统「减少动态效果」（`prefers-reduced-motion`）。
- **字体排版**：`Source Serif 4`（衬线标题/正文）+ `Inter`（界面）+ `JetBrains Mono`（页码、比例、时间等宽数字），配合中文系统/Noto 字体栈；Google Fonts 采用非阻塞异步加载，离线环境即开即读。

---

## 核心功能

| 平台 | 技术栈 | 状态 |
|---|---|---|
| **Web / 单文件预览** | Vite + 原生 JS/CSS | ✅ 可构建运行 |
| **Android** | Capacitor 7 | ✅ 已发布签名 `.apk`，支持覆盖升级、屏幕常亮、音量键翻页与外部文件关联打开 |
| **Windows** | Electron + electron-builder | ✅ GitHub Actions 自动打包便携版与安装版 `.exe` |

- **书架与本地存储**：多选导入与全局拖拽导入 EPUB / PDF / TXT（SHA-256 指纹去重提醒），书籍文件、阅读进度、书签与划线批注均仅保存在本机 IndexedDB（不上传）。支持最近阅读 / 导入时间 / 书名 / 自定义排序、长按拖拽排序、关键词与状态筛选（`全部 / 在读 / 未读 / 已读完`），无封面书籍按书名生成低饱和度纸感/水墨封面。内置自创示例小说《灯塔与信》。
- **阅读时长统计**：纯本地 `localStorage` 计时（2 分钟无操作自动暂停、单次增量上限 30 秒），提供今日 / 近 7 日 / 累计 / 连续阅读天数、近 7 日柱状图与各书籍时长明细，可一键确认清除。
- **TXT**：自动识别 UTF-8 / UTF-16 / GB18030（兼容 GBK）编码，按中文章节标题自动分章生成目录，无章节时自动分段。
- **EPUB**：解析 `container.xml` → OPF 元数据/manifest/spine → EPUB3 nav 或 NCX 目录；支持书内排版样式作用域隔离与安全清洗（可在设置中一键开关）；自动识别固定版式（fixed-layout）并整体缩放适配窗口；清理 `<script>`、事件属性及危险链接。
- **PDF**：基于 `pdfjs-dist` 的 Canvas + TextLayer 渲染，支持选字复制、目录书签（outline）、页码跳转、50%–300% 缩放、墨夜柔和反色；默认整页适配窗口。
- **真分页与沉浸阅读**：TXT / EPUB 按当前窗口大小自动分栏分页（每页恰好填满窗口，无纵向滚动条）；底部静默运行页脚显示当前时间与章节/页码进度；点左侧上一页、右侧下一页、中间显隐悬浮工具栏（首次安装仅提示一次）；亦支持左右滑动、滚轮、键盘 `←` `→` 与 Android 音量键翻页；更改字号/行距/段距/缩进/字体/主题/窗口大小后自动以页首字符偏移锚点保持阅读位置。
- **划线摘录与批注**：TXT / EPUB 选中文本弹出悬浮工具条，支持 4 种纸感墨色划线、行内写批注、复制摘录；点击已有划线可改色/改批注/删除；在「目录 → 笔记」集中管理并一键导出按章节分组的 Markdown 读书笔记。
- **全文搜索与书签**：`Ctrl/Cmd+F` 异步分批全文搜索（支持区分大小写、上下文高亮、上一个/下一个跳转，分页增量渲染 +「加载更多」，支持上万条命中不卡顿）；`Ctrl/Cmd+D` 一键添加本地书签，支持备注与管理。
- **阅读设置与本地备份**：暖白 / 素青 / 墨夜 / 跟随系统，14–32px 字号（`A−/A+` 步进 + 实时预览），行距、段距、首行缩进、阅读亮度遮罩、字体、离线繁转简显示、EPUB 书内样式开关、墨夜 PDF 反色、屏幕常亮、音量键翻页；支持一键导出/导入本地 JSON 备份（设置、排序、统计、书签与划线批注）。

---

## 本地开发

环境要求：Node.js 18+（Android 编译另需 JDK 21+ 与 Android SDK）。

```bash
npm install            # 安装依赖
npm run dev            # 启动开发服务器
npm test               # 运行核心逻辑单元测试（31 项）
npm run build          # 构建 Web 版到 dist/
npm run preview        # 本地预览 dist/
npm run android:sync   # 构建 Web 并同步到 Android 工程
```

## 版本同步与覆盖安装

本项目使用**纯数字版本号**（如 `1.0.5`，无 `v` 前缀），并提供一键同步脚本：

```bash
npm run version:bump -- 1.0.5
```

该脚本会自动校验纯数字格式，并同步更新：
- `package.json` → `version`
- `index.html` → 界面版本号显示
- `android/app/build.gradle` → `versionName` 与自增 `versionCode`

Android 发布包通过持久化 Release 密钥签名（密钥保存在 GitHub Actions Encrypted Secrets 中，不入库）。推送版本标签（如 `v1.0.5` 或 `1.0.5`）或在 Actions 页面手动运行工作流即可自动构建、签名并上传 `.apk` / `.exe` 至 Release 页面：

- 本地打包：`./gradlew assembleRelease`（在 `android/` 目录下执行，需设置 `ANDROID_KEYSTORE_*` 环境变量或提供本地 `android/keystore.properties`）
- 云端打包：见 [.github/workflows/build.yml](.github/workflows/build.yml)

---

## 项目结构

```text
qing-jian/
├── index.html                 # 页面骨架与 Liquid Glass SVG 折射滤镜
├── src/
│   ├── main.js                # 应用主协调层（设置、阅读器生命周期、真分页、目录/书签、备份与原生桥接）
│   ├── ui-shelf.js            # 书架 UI 控制器（排序、筛选、长按拖拽重排、去重导入）
│   ├── ui-search.js           # 全文搜索 UI 控制器（分页增量渲染、正文与 PDF 高亮）
│   ├── ui-highlights.js       # 划线摘录/批注 UI 控制器（选区条、笔记抽屉、Markdown 导出）
│   ├── ui-stats.js            # 阅读时长统计 UI 控制器（防挂机计时、统计抽屉）
│   ├── styles.css             # 暖白纸感主题、Liquid Glass、物理弹簧动效、真分页样式
│   ├── paging.js              # 真分页、点击分区、滑动手势、锚点与进度迁移纯逻辑
│   ├── txt.js                 # TXT 编码识别与自动分章
│   ├── epub.js                # EPUB 解析、资源处理与书内样式加载
│   ├── css-scope.js           # 书内 CSS 作用域隔离与安全清洗
│   ├── pdf.js                 # PDF 渲染（pdfjs-dist canvas + TextLayer）
│   ├── search.js              # 全文搜索纯逻辑
│   ├── shelf.js               # 书架排序、筛选、封面配色与去重纯逻辑
│   ├── stats.js               # 本地阅读时长统计纯逻辑
│   ├── highlights.js          # 划线批注规范化、DOM 安全包裹与 Markdown 导出
│   ├── zh-convert.js          # 轻量离线繁转简映射（783 组校验二字对）
│   ├── backup.js              # 本地 JSON 备份序列化与校验（v2，兼容 v1）
│   ├── db.js                  # IndexedDB 存储（v3：书籍、文件、书签、划线批注）
│   └── sample.js              # 内置示例小说
├── scripts/
│   └── bump-version.mjs       # 纯数字版本号同步脚本
├── tests/test.mjs             # 核心逻辑测试（31 项）
├── electron/main.cjs          # Windows 桌面壳
├── android/                   # Capacitor Android 工程（返回手势、状态栏、常亮、音量键、文件 Intent）
├── public/                    # 应用图标（icon.svg / icon.png）
├── capacitor.config.ts        # Capacitor 配置
├── vite.config.js             # Web 构建配置
├── vite.preview.config.js     # 单文件预览构建配置
└── LICENSE                    # GPL-3.0 开源协议
```

---

## 已知限制

- 不支持 DRM 加密电子书与云同步，数据仅存本机（可通过设置中的「本地数据备份」手动导出/导入 JSON）。
- 扫描版 PDF 无文本层，不支持选字与搜索（可正常翻页查看）。
- 正文划线摘录与批注目前仅支持 TXT / EPUB，暂不支持 PDF 画布划线。
- 离线繁转简内置 783 组常见文学繁体→简体二字对，并非完整词库。
- EPUB 远程外链资源（图片/字体/样式表）默认拦截，保护隐私。
- 全文搜索支持分页增量渲染（「加载更多」），安全上限 50000 处。

---

## 开源协议

本项目基于 [GNU General Public License v3.0 (GPL-3.0)](LICENSE) 开源。
