// 点击翻页与字号的纯逻辑（无 DOM 依赖，可单元测试）

export const FONT_SIZE_MIN = 14;
export const FONT_SIZE_MAX = 32;

/** 把任意输入钳制为合法字号（整数 px） */
export function clampFontSize(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return 18;
  return Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, n));
}

/** A− / A＋ 步进：delta 为 +1 / -1（或任意步数），到边界不再越界 */
export function stepFontSize(current, delta) {
  return clampFontSize(clampFontSize(current) + delta);
}

/**
 * 点击区域判定：左 1/3 上一页，右 1/3 下一页，中间 1/3 切换工具栏。
 * x 为相对阅读区左边缘的横坐标，width 为阅读区宽度。
 */
export function clickZone(x, width) {
  if (!width || width <= 0) return 'center';
  const ratio = x / width;
  if (ratio < 1 / 3) return 'left';
  if (ratio > 2 / 3) return 'right';
  return 'center';
}

/** 指针按下到松开的移动距离是否已构成拖动/滑动（构成则不应触发点击翻页） */
export function isDragDistance(dx, dy, threshold = 10) {
  return Math.hypot(dx, dy) > threshold;
}

/* ---------------- 真分页（v0.3.1）：按窗口大小分栏分页 ----------------
 * 实现方式：正文容器高度 = 阅读窗口高度，CSS 多栏（column-fill:auto）
 * 把一章切成若干「栏」，每栏宽 = 正文区宽、高 = 窗口高，恰好一页；
 * 翻页即把多栏容器横向平移一栏宽+栏距，页内无纵向滚动。
 * 以下为可单测的纯逻辑：页数/页码换算、字符偏移锚点、旧进度迁移。 */

/** 由多栏容器 scrollWidth 推算总页数（每页宽 columnWidth，页间距 gap） */
export function pageCountFromScrollWidth(scrollWidth, columnWidth, gap = 0) {
  if (!columnWidth || columnWidth <= 0) return 1;
  const step = columnWidth + gap;
  // scrollWidth = pages*columnWidth + (pages-1)*gap（末栏后无 gap）
  return Math.max(1, Math.round((scrollWidth + gap) / step));
}

/** 把页码钳制到 [0, pageCount-1] */
export function clampPage(page, pageCount) {
  const n = Math.max(1, Math.floor(pageCount) || 1);
  const p = Math.floor(Number(page)) || 0;
  return Math.min(n - 1, Math.max(0, p));
}

/** 某横坐标（相对第一页左边缘）落在第几页 */
export function pageForX(x, columnWidth, gap = 0, pageCount = Infinity) {
  if (!columnWidth || columnWidth <= 0) return 0;
  const page = Math.floor((x + 2) / (columnWidth + gap));
  return Math.max(0, Math.min(page, pageCount - 1));
}

/**
 * 翻页决策：页内翻页 / 跨章 / 已到全书首尾。
 * 返回 {action:'page', page} | {action:'next-chapter'} | {action:'prev-chapter'}
 *        | {action:'at-start'} | {action:'at-end'}
 */
export function turnPageTarget({ page, pageCount, chapterIndex, totalChapters, direction }) {
  const pages = Math.max(1, pageCount || 1);
  const p = clampPage(page, pages);
  if (direction > 0) {
    if (p < pages - 1) return { action: 'page', page: p + 1 };
    if (chapterIndex < totalChapters - 1) return { action: 'next-chapter' };
    return { action: 'at-end' };
  }
  if (p > 0) return { action: 'page', page: p - 1 };
  if (chapterIndex > 0) return { action: 'prev-chapter' };
  return { action: 'at-start' };
}

/** 字符偏移 → 所在页（pageStartOffsets 为每页首字偏移，升序） */
export function pageForOffset(offset, pageStartOffsets) {
  if (!pageStartOffsets || !pageStartOffsets.length) return 0;
  const target = Math.max(0, Number(offset) || 0);
  let lo = 0, hi = pageStartOffsets.length - 1, ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (pageStartOffsets[mid] <= target) { ans = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return ans;
}

/** 章内比例（0–1）→ 字符偏移；旧版滚动进度按比例换算锚点时用 */
export function ratioToOffset(ratio, textLength) {
  const r = Math.min(1, Math.max(0, Number(ratio) || 0));
  return Math.round(r * Math.max(0, textLength || 0));
}

/** 字符偏移 → 章内比例（0–1） */
export function offsetToRatio(offset, textLength) {
  if (!textLength || textLength <= 0) return 0;
  return Math.min(1, Math.max(0, (Number(offset) || 0) / textLength));
}

const clampRatio = (v) => Math.min(1, Math.max(0, Number(v) || 0));

/**
 * 进度迁移：兼容旧版 {chapterIndex, scrollRatio, page, percent}（滚动式）
 * 与新版 {chapterIndex, anchorOffset, chapterRatio, pageIndex, pageCount, page, percent}。
 * 旧版只有 scrollRatio 时，把它当作章内比例锚点（anchorOffset=null，
 * 渲染后按比例换算字符偏移再定位到页），不丢进度、不报错。
 */
export function migrateProgress(progress) {
  const p = progress && typeof progress === 'object' ? progress : {};
  const hasAnchor = Number.isFinite(p.anchorOffset) && p.anchorOffset >= 0;
  const chapterRatio = clampRatio(
    Number.isFinite(p.chapterRatio) ? p.chapterRatio : p.scrollRatio,
  );
  return {
    chapterIndex: Math.max(0, Math.floor(Number(p.chapterIndex)) || 0),
    anchorOffset: hasAnchor ? Math.floor(p.anchorOffset) : null,
    chapterRatio,
    pageIndex: Math.max(0, Math.floor(Number(p.pageIndex)) || 0),
    pageCount: Math.max(1, Math.floor(Number(p.pageCount)) || 1),
    page: Math.max(1, Math.floor(Number(p.page)) || 1),
    percent: Math.min(100, Math.max(0, Number(p.percent) || 0)),
  };
}

/** 左右滑动手势判定：返回 +1（左滑，下一页）/ -1（右滑，上一页）/ 0（不是横滑） */
export function swipeDirection(dx, dy, threshold = 56) {
  if (Math.abs(dx) < threshold) return 0;
  if (Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
  return dx < 0 ? 1 : -1;
}

/* ---------------- 仿真翻页（v0.5，v0.5.1 放慢柔化）：活页绕书脊 3D 翻转 ----------------
 * 下一页：活页 = 当前页克隆，底层先切到目标页，活页 0° → -180° 翻走，露出目标页。
 * 上一页：底层先切到目标页并以当前页快照盖住，活页 = 目标页克隆，
 *         -180°（在书脊左侧、纸背朝外）→ 0° 落回页面，如把左边的页翻回来。
 * v0.5.1：默认时长 560→900ms（舒缓），活页横向分条链式弯曲（纸面成弧、
 * 页尖滞后），角度曲线起手轻缓、中段顺畅、落页减速带极轻微落定。
 * 以下为可单测的纯逻辑：速度档、翻页计划、角度/弯曲曲线、阴影强度、连点状态机。 */

/** 翻页速度三档（ms）：舒缓为默认（用户反馈 560ms 太快），适中/明快供偏好快翻者 */
export const FLIP_SPEEDS = { gentle: 900, medium: 650, brisk: 450 };
export const FLIP_DURATION_MS = FLIP_SPEEDS.gentle;

/** 任意输入（旧设置/损坏值）→ 合法速度档，默认舒缓 */
export function normalizeFlipSpeed(value) {
  return Object.prototype.hasOwnProperty.call(FLIP_SPEEDS, value) ? value : 'gentle';
}

/** 速度档 → 动画时长（ms） */
export function flipDurationMs(speed) {
  return FLIP_SPEEDS[normalizeFlipSpeed(speed)];
}

/** 活页横向分条数：条链逐段转角形成弧面弯曲，消除硬板绕轴的僵硬感 */
export const FLIP_STRIPS = 5;

/**
 * 翻页角度曲线：进度 p（0–1，线性时间）→ 已翻比例（0–1）。
 * 分段关键帧：起手轻缓加速（纸页被轻轻揭起）、中段顺畅、
 * 落页前明显减速，末段极轻微越过再落定（1.004→1，无弹跳感）。
 */
const FLIP_ANGLE_KEYS = [
  [0, 0], [0.14, 0.055], [0.3, 0.2], [0.48, 0.45],
  [0.66, 0.7], [0.82, 0.885], [0.93, 0.982], [0.97, 1.004], [1, 1],
];
export function flipAngleRatio(progress) {
  const p = Math.min(1, Math.max(0, Number(progress) || 0));
  for (let i = 1; i < FLIP_ANGLE_KEYS.length; i++) {
    const [p1, v1] = FLIP_ANGLE_KEYS[i];
    if (p <= p1) {
      const [p0, v0] = FLIP_ANGLE_KEYS[i - 1];
      const t = p1 === p0 ? 0 : (p - p0) / (p1 - p0);
      // 段内 smoothstep，保证关键帧之间速度连续、不顿挫
      return v0 + (v1 - v0) * (t * t * (3 - 2 * t));
    }
  }
  return 1;
}

/** 弯曲强度（页尖相对书脊的滞后角，度）：两端为 0（纸面平整），中段最大 */
export const FLIP_MAX_BEND_DEG = 30;
export function flipBendDeg(progress) {
  const p = Math.min(1, Math.max(0, Number(progress) || 0));
  if (p <= 0 || p >= 1) return 0;
  return FLIP_MAX_BEND_DEG * Math.pow(Math.sin(Math.PI * p), 0.85);
}

/**
 * 某进度下每条活页的相对转角（度，链式嵌套：条 i 绕条 i-1 右边缘转）。
 * 累计角沿页宽渐变：书脊侧领转、页尖滞后 bend 度，纸面成弧；
 * 进度 0/1 时弯曲为 0、各条累计角一致（整页平整落定）。
 * direction>0 下一页（0→-180，页尖滞后即累计角偏向 0）；
 * direction<0 上一页（-180→0，页尖滞后即累计角更负）。
 */
export function flipStripAngles(progress, direction, strips = FLIP_STRIPS) {
  const n = Math.max(1, Math.floor(strips) || 1);
  const plan = flipPlan(direction);
  const base = plan.fromAngle + (plan.toAngle - plan.fromAngle) * flipAngleRatio(progress);
  const bend = flipBendDeg(progress) * (direction > 0 ? 1 : -1);
  const angles = [];
  let prevCumulative = 0;
  for (let i = 0; i < n; i++) {
    // 条中心位置权重（书脊→页尖渐增，略偏页尖使弯曲主要发生在外半页）
    const weight = Math.pow((i + 0.5) / n, 1.25);
    const cumulative = base + bend * weight;
    angles.push(i === 0 ? cumulative : cumulative - prevCumulative);
    prevCumulative = cumulative;
  }
  return angles;
}

/** 翻页计划：角度起止、活页取哪一页、是否需要当前页快照作底层 */
export function flipPlan(direction) {
  if (direction > 0) {
    return { direction: 1, fromAngle: 0, toAngle: -180, leafSource: 'current', needsUnderlay: false };
  }
  return { direction: -1, fromAngle: -180, toAngle: 0, leafSource: 'target', needsUnderlay: true };
}

/** 翻页进度（0–1）→ 纸面明暗/投影强度：两端为 0、翻到一半（纸页竖起）最强 */
export function flipShadeOpacity(progress) {
  const p = Math.min(1, Math.max(0, Number(progress) || 0));
  if (p <= 0 || p >= 1) return 0;
  return Math.sin(Math.PI * p);
}

/**
 * 连点状态机：翻页进行中又收到翻页请求时怎么办。
 * - phase 为空（没在翻）：'start' 直接开始
 * - 'switching'（底层正在切章/渲染 PDF）：'queue' 排队（上限 3），切完再依次翻，不能打断
 * - 'animating' 且刚开始（如键盘连发）：'queue' 排队，避免克隆页高频重建；
 *   阈值随动画时长缩放（约时长的 26%，900ms→约 235ms、450ms→约 120ms）
 * - 'animating' 已进行一段：'interrupt' 立即结束当前动画（底层已是目标页），从目标页继续翻，不错页
 * - 队列已满：'drop' 丢弃多余请求（键盘长按连发不堆积）
 */
export function flipRequestDecision({ phase, elapsedMs = 0, pendingCount = 0, durationMs = FLIP_DURATION_MS } = {}) {
  if (!phase) return 'start';
  const queueWindowMs = Math.min(260, Math.max(110, (Number(durationMs) || FLIP_DURATION_MS) * 0.26));
  if (phase === 'switching' || elapsedMs < queueWindowMs) return pendingCount < 3 ? 'queue' : 'drop';
  return 'interrupt';
}

/* ---------- v0.6.0 仿真卷页（起点式斜向卷角）几何 ----------
 * 折线斜贯页面：上端点跑得快、下端点跑得慢，页角从右下（上一页为左下）
 * 卷起。正面 = 页面在折线内侧的部分；纸背 = 折起部分沿折线镜像反射后
 * 的区域，内容同样镜像（透字效果）。纯几何，可单测。 */
function clipHalfPlane(poly, A, B, keepSign) {
  const out = [];
  const cross = (P) => (B.x - A.x) * (P.y - A.y) - (B.y - A.y) * (P.x - A.x);
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i];
    const prev = poly[(i + poly.length - 1) % poly.length];
    const cCur = cross(cur) * keepSign;
    const cPrev = cross(prev) * keepSign;
    if (cCur >= 0) {
      if (cPrev < 0) {
        const t = cPrev / (cPrev - cCur);
        out.push({ x: prev.x + (cur.x - prev.x) * t, y: prev.y + (cur.y - prev.y) * t });
      }
      out.push(cur);
    } else if (cPrev >= 0) {
      const t = cPrev / (cPrev - cCur);
      out.push({ x: prev.x + (cur.x - prev.x) * t, y: prev.y + (cur.y - prev.y) * t });
    }
  }
  return out;
}

export function curlGeometry(progress, width, height, direction = 1) {
  const p = Math.min(1, Math.max(0, Number(progress) || 0));
  const W = Math.max(1, width);
  const H = Math.max(1, height);
  const dir = direction > 0 ? 1 : -1;
  // 页角拖拽点 C：从右下角（上一页左下角）沿弧线扫到对侧外，
  // 折线 = 原页角与 C 连线的垂直平分线（真实卷页几何，纸背恰好
  // 落在折线与 C 之间，不会大面积盖住未翻的正面）
  const smooth = p * p * (3 - 2 * p);
  const corner = { x: dir > 0 ? W : 0, y: H };
  const travel = Math.pow(smooth, 1.6) * 2.15 * W;
  const cx = dir > 0 ? W - travel : travel;
  const cy = H - 0.16 * H * Math.sin(Math.PI * smooth) - 0.04 * H * smooth;
  const C = { x: cx, y: cy };
  const M = { x: (corner.x + C.x) / 2, y: (corner.y + C.y) / 2 };
  let dx = C.x - corner.x;
  let dy = C.y - corner.y;
  if (Math.hypot(dx, dy) < 0.001) { dx = -dir; dy = 0; }
  const len = Math.hypot(dx, dy);
  const ux = -dy / len; // 折线方向（垂直于拖拽方向）
  const uy = dx / len;
  const T = { x: M.x - ux * 2 * H, y: M.y - uy * 2 * H };
  const B = { x: M.x + ux * 2 * H, y: M.y + uy * 2 * H };
  const rect = [{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }];
  // 正面 = 折线靠书脊一侧；折起部分 = 靠原页角一侧
  const spine = { x: dir > 0 ? -W : 2 * W, y: H / 2 }; // 远参考点，折线扫过书脊后判定不翻转
  const crossSpine = (B.x - T.x) * (spine.y - T.y) - (B.y - T.y) * (spine.x - T.x);
  const frontSign = crossSpine >= 0 ? 1 : -1;
  const front = clipHalfPlane(rect, T, B, frontSign);
  const folded = clipHalfPlane(rect, T, B, -frontSign);
  const a = 2 * ux * ux - 1;
  const b = 2 * ux * uy;
  const c = 2 * ux * uy;
  const d = 2 * uy * uy - 1;
  const e = M.x - (a * M.x + c * M.y);
  const f = M.y - (b * M.x + d * M.y);
  const reflect = (P) => ({ x: a * P.x + c * P.y + e, y: b * P.x + d * P.y + f });
  const back = folded.map(reflect);
  const nx = dx / len;
  const ny = dy / len;
  const shadeAngle = Math.atan2(nx, -ny) * 180 / Math.PI;
  const foldAngle = Math.atan2(uy, ux) * 180 / Math.PI;
  return { front, back, matrix: [a, b, c, d, e, f], fold: [T, B], foldMid: M, foldAngle, cornerPoint: C, shadeAngle };
}
