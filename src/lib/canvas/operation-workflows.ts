import type { Artwork } from "../mock-data";
import { estimateTextNodeHeight } from "./node-geometry";
import type { CanvasTextNode } from "./text-document-model";
import type { ImportedManifest } from "./workflow-clipboard";

export type OperationWorkflowRatio = "1:1" | "3:4" | "4:3" | "16:9" | "9:16";

export type OperationWorkflowInputSpec = {
  key: string;
  kind: "image" | "text";
  title: string;
  uploadLabel?: string;
  defaultContent?: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type OperationWorkflowStepSpec = {
  key: string;
  title: string;
  ratio: OperationWorkflowRatio;
  prompt: string;
  sourceKeys: readonly string[];
  x: number;
  y: number;
  width: number;
  height: number;
};

export type OperationWorkflowPreset = {
  id: string;
  title: string;
  shortLabel: string;
  badge: string;
  summary: string;
  beforeImage: string;
  coverImage: string;
  beforeTag: string;
  afterTag: string;
  inputs: readonly OperationWorkflowInputSpec[];
  steps: readonly OperationWorkflowStepSpec[];
};

const INPUT_X = 0;
const STEP_X = 480;
const INPUT_SIZE = 340;
const STEP_W = 370;
const STEP_VERTICAL_MARGIN = 64;

function singleInputY(steps: readonly OperationWorkflowStepSpec[]) {
  const last = steps[steps.length - 1];
  const stackHeight = last ? last.y + last.height : INPUT_SIZE;
  return Math.max(0, Math.round((stackHeight - INPUT_SIZE) / 2));
}

function buildPreset(spec: {
  id: string;
  title: string;
  shortLabel: string;
  badge: string;
  summary: string;
  beforeImage: string;
  coverImage: string;
  beforeTag: string;
  afterTag: string;
  inputs: Array<Omit<OperationWorkflowInputSpec, "x" | "y" | "width" | "height">>;
  steps: Array<{
    key: string;
    title: string;
    ratio: OperationWorkflowRatio;
    prompt: string;
    sourceKeys: readonly string[];
  }>;
}): OperationWorkflowPreset {
  const steps = stepNodes(spec.steps);
  const inputs: OperationWorkflowInputSpec[] = [];
  if (spec.inputs.length === 1 && spec.inputs[0].kind === "image") {
    inputs.push({
      ...spec.inputs[0],
      x: INPUT_X,
      y: singleInputY(steps),
      width: INPUT_SIZE,
      height: INPUT_SIZE,
    });
  } else {
    let cursorY = 0;
    for (const slot of spec.inputs) {
      const height =
        slot.kind === "text"
          ? estimateTextNodeHeight({
              content: slot.defaultContent || "",
              prompt: "",
              width: INPUT_SIZE,
              sourceIds: [],
            })
          : INPUT_SIZE;
      inputs.push({
        ...slot,
        x: INPUT_X,
        y: cursorY,
        width: INPUT_SIZE,
        height,
      });
      cursorY += height + 54;
    }
  }
  return {
    id: spec.id,
    title: spec.title,
    shortLabel: spec.shortLabel,
    badge: spec.badge,
    summary: spec.summary,
    beforeImage: spec.beforeImage,
    coverImage: spec.coverImage,
    beforeTag: spec.beforeTag,
    afterTag: spec.afterTag,
    inputs,
    steps,
  };
}

function stepNodes(
  specs: Array<{
    key: string;
    title: string;
    ratio: OperationWorkflowRatio;
    prompt: string;
    sourceKeys: readonly string[];
  }>
): OperationWorkflowStepSpec[] {
  let cursorY = 0;
  return specs.map((spec) => {
    const height = estimateTextNodeHeight({
      content: spec.prompt,
      prompt: "",
      width: STEP_W,
      sourceIds: [...spec.sourceKeys],
    });
    const node: OperationWorkflowStepSpec = {
      ...spec,
      x: STEP_X,
      y: cursorY,
      width: STEP_W,
      height,
    };
    const minRowPitch = spec.ratio === "3:4" || spec.ratio === "9:16" ? 470 : 388;
    cursorY += Math.max(height + STEP_VERTICAL_MARGIN, minRowPitch);
    return node;
  });
}

/**
 * 标品与消费品电商运营高频预设工作流目录（单一事实源）。
 * 首页入口与画布实例化共享本清单；不含服装类目。
 */
export const OPERATION_WORKFLOW_PRESETS: readonly OperationWorkflowPreset[] = [
  buildPreset({
    id: "new-product-main-suite",
    title: "新品主图全套",
    shortLabel: "新品主图全套",
    badge: "1 图 → 4 张主图",
    summary: "传 1 张普通商品图，一次出白底图、场景图、卖点质感与竖版首图",
    beforeImage: "/demos/ops-workflows/new-product-main-suite-before.webp",
    coverImage: "/demos/ops-workflows/new-product-main-suite-after.webp",
    beforeTag: "普通原图",
    afterTag: "成套主图",
    inputs: [
      {
        key: "product",
        kind: "image",
        title: "初始商品图",
        uploadLabel: "上传商品图",
      },
    ],
    steps: [
      {
        key: "white-bg",
        title: "1. 合规白底主图",
        ratio: "1:1",
        sourceKeys: ["product"],
        prompt:
          "以参考商品图为主体生成电商合规白底主图。纯白干净背景（#FFFFFF），商品居中完整露出且占比约 75%，底部保留自然柔和接触阴影。严格保持原商品外形比例、材质纹理、Logo 与包装文字清晰准确，不新增任何文字水印、促销标签或未经确认的配件。",
      },
      {
        key: "lifestyle-scene",
        title: "2. 生活场景主图",
        ratio: "1:1",
        sourceKeys: ["product"],
        prompt:
          "将参考商品自然置入高质感真实使用场景中。柔和自然侧逆光，浅景深微虚化背景，搭配克制且符合商品调性的台面与少量生活道具，不遮挡主体轮廓。严格保持商品外观结构、颜色、材质反射与包装文字一致，画面通透高级，具备高点击率。",
      },
      {
        key: "selling-point",
        title: "3. 核心卖点质感图",
        ratio: "1:1",
        sourceKeys: ["product"],
        prompt:
          "商业棚拍微距质感主图，突出参考商品的工艺细节、材质光泽与结构层次。干净低饱和度浅色背景，精准轮廓光勾勒商品边缘，画面上方与一侧保留约 25% 简洁留白区便于后续排版。不改变商品真实结构与文字，不自动添加虚假参数或功效文字。",
      },
      {
        key: "feed-vertical",
        title: "4. 信息流竖版首图",
        ratio: "3:4",
        sourceKeys: ["product"],
        prompt:
          "3:4 竖版电商信息流与搜索推荐首图。将参考商品放在画面中下方黄金视觉焦点，自然明亮的居家或桌面生活光影，背景干净有空间纵深，顶部保留清爽留白区域。严格保持商品比例、Logo 与材质真实一致，主体一眼清晰吸睛。",
      },
    ],
  }),
  buildPreset({
    id: "ecommerce-detail-modules",
    title: "电商详情页模块",
    shortLabel: "电商详情页模块",
    badge: "1 图 → 4 张详情图",
    summary: "上传商品图，按详情页结构生成首屏视觉、材质特写、场景与背书",
    beforeImage: "/demos/ops-workflows/ecommerce-detail-modules-before.webp",
    coverImage: "/demos/ops-workflows/ecommerce-detail-modules-after.webp",
    beforeTag: "商品原图",
    afterTag: "详情视觉",
    inputs: [
      {
        key: "product",
        kind: "image",
        title: "初始商品图",
        uploadLabel: "上传商品图",
      },
    ],
    steps: [
      {
        key: "detail-hero",
        title: "1. 首屏卖点主视觉",
        ratio: "3:4",
        sourceKeys: ["product"],
        prompt:
          "电商详情页第一屏主视觉海报底图，3:4 竖版构图。商品位于画面中下区域稳定陈列，高级浅色建筑感台面与柔光渐变背景，上方留出宽裕干净的标题排版区。严格保留原商品形态、Logo 与包装细节，不凭空编造价格或功效文字。",
      },
      {
        key: "detail-craft",
        title: "2. 材质工艺微距特写",
        ratio: "3:4",
        sourceKeys: ["product"],
        prompt:
          "电商详情页工艺细节展示图，3:4 竖版。微距近景聚焦参考商品的表面肌理、接缝做工、按键或包装质感，精准商业布光呈现真实高光与细腻纹理，浅灰米白干净背景，留出局部说明空间。严格忠于原商品外观细节。",
      },
      {
        key: "detail-usage",
        title: "3. 真实使用场景展示",
        ratio: "3:4",
        sourceKeys: ["product"],
        prompt:
          "电商详情页生活场景代入图，3:4 竖版。将参考商品放在贴合目标客群的明亮现代家居或办公桌面场景中，清晨自然阳光透过窗帘形成柔和光斑，营造真实可信的使用氛围。主体清晰突出且完整保留原商品外观与标识。",
      },
      {
        key: "detail-quality",
        title: "4. 品质安心背书构图",
        ratio: "3:4",
        sourceKeys: ["product"],
        prompt:
          "电商详情页品质背书模块底图，3:4 竖版。参考商品呈端正对称的商业静物陈列，搭配纯净石材或原木几何展台，色调克制高级、光线干净均匀，周围保留整齐视觉留白用于承接认证或售后信息。不自行添加虚假认证徽标与乱码文字。",
      },
    ],
  }),
  buildPreset({
    id: "bestseller-replicate",
    title: "爆款主图复刻",
    shortLabel: "爆款主图复刻",
    badge: "2 图 → 2 张复刻图",
    summary: "传自家商品与爆款参考图，保留商品外观，一键复刻爆款构图光影",
    beforeImage: "/demos/ops-workflows/bestseller-replicate-before.webp",
    coverImage: "/demos/ops-workflows/bestseller-replicate-after.webp",
    beforeTag: "商品+参考",
    afterTag: "同款复刻",
    inputs: [
      {
        key: "product",
        kind: "image",
        title: "我的商品图",
        uploadLabel: "上传我的商品图",
      },
      {
        key: "reference",
        kind: "image",
        title: "爆款参考图",
        uploadLabel: "上传爆款参考图",
      },
    ],
    steps: [
      {
        key: "replicate-hero",
        title: "1. 爆款同款复刻主图",
        ratio: "1:1",
        sourceKeys: ["product", "reference"],
        prompt:
          "以第 1 张「我的商品图」作为唯一商品主体，借鉴第 2 张「爆款参考图」的画面构图、机位视角、主体占比、配色氛围与主光方向进行同款商业主图复刻。严格保留第 1 张商品的真实外形、材质、Logo 与文字，彻底去除第 2 张参考图中的他牌商品、Logo、水印与促销文字，使商品与场景自然融合并带有真实接触阴影。",
      },
      {
        key: "replicate-variant",
        title: "2. 同风格延展副图",
        ratio: "1:1",
        sourceKeys: ["product", "reference"],
        prompt:
          "继续以第 1 张「我的商品图」为主体，延续第 2 张「爆款参考图」的整体色调、布光风格与场景质感，改用略微偏侧的 3/4 视角与更舒展的副图构图，作为同系列商品的第 2 张承接副图。严格保持第 1 张商品细节真实一致，绝不混入参考图中的竞品标识与无关文字。",
      },
    ],
  }),
  buildPreset({
    id: "main-image-ctr-variants",
    title: "主图裂变测款",
    shortLabel: "主图裂变测款",
    badge: "1 图 → 4 组测款图",
    summary: "同一商品出棚拍、居家、强对比、互动 4 种风格，直通车快速测点击",
    beforeImage: "/demos/ops-workflows/main-image-ctr-variants-before.webp",
    coverImage: "/demos/ops-workflows/main-image-ctr-variants-after.webp",
    beforeTag: "1张商品图",
    afterTag: "4种测款风",
    inputs: [
      {
        key: "product",
        kind: "image",
        title: "初始商品图",
        uploadLabel: "上传商品图",
      },
    ],
    steps: [
      {
        key: "ctr-studio",
        title: "1. 极简棚拍质感版",
        ratio: "1:1",
        sourceKeys: ["product"],
        prompt:
          "高点击率测款方案 A（极简棚拍风）：将参考商品置于高级浅暖灰渐变棚拍背景中，搭配极简几何底座，清晰立体轮廓光与柔和投影，视觉干练聚焦，凸显品质感。严格保留商品结构、颜色与包装文字，不添加多余文字。",
      },
      {
        key: "ctr-home",
        title: "2. 居家自然光生活版",
        ratio: "1:1",
        sourceKeys: ["product"],
        prompt:
          "高点击率测款方案 B（真实居家生活风）：将参考商品置于阳光洒入的实木或岩板生活台面，背景自然柔和虚化，呈现真实温馨的日常使用氛围，提升点击信任感。商品占画面主体且严格保持原外观与 Logo 一致。",
      },
      {
        key: "ctr-contrast",
        title: "3. 强对比吸睛卖点版",
        ratio: "1:1",
        sourceKeys: ["product"],
        prompt:
          "高点击率测款方案 C（强对比吸睛构图）：采用微仰拍略带张力的商业广告视角，用与商品形成明快对比的干净纯色/撞色质感背景和利落光影层次，在搜索缩略图中一眼跳脱。严格保持商品真实形态与细节，不添加乱码或虚假价格标签。",
      },
      {
        key: "ctr-hand",
        title: "4. 手部互动使用版",
        ratio: "1:1",
        sourceKeys: ["product"],
        prompt:
          "高点击率测款方案 D（真实拿取/互动视角）：自然干净的人手轻拿或展示参考商品，直观传递商品真实大小与握持手感，柔和日常室内自然光，背景简洁不杂乱。确保手指结构自然、不遮挡商品核心 Logo 与包装文字，商品等比真实还原。",
      },
    ],
  }),
  buildPreset({
    id: "campaign-promo-kit",
    title: "大促海报套图",
    shortLabel: "大促海报套图",
    badge: "1 图 + 文案 → 3 张",
    summary: "传图并改一次活动文案，同步生成横版 Banner、活动方图与社群海报",
    beforeImage: "/demos/ops-workflows/campaign-promo-kit-before.webp",
    coverImage: "/demos/ops-workflows/campaign-promo-kit-after.webp",
    beforeTag: "普通原图",
    afterTag: "大促套图",
    inputs: [
      {
        key: "product",
        kind: "image",
        title: "初始商品图",
        uploadLabel: "上传商品图",
      },
      {
        key: "brief",
        kind: "text",
        title: "活动文案（可修改）",
        defaultContent:
          "活动主标题：限时焕新特惠\n副标题：人气好物直降\n活动说明：下单享专属礼遇（请直接替换为本次真实活动文案，如不需文字可留空）",
      },
    ],
    steps: [
      {
        key: "promo-banner",
        title: "1. 首页大促横版 Banner",
        ratio: "16:9",
        sourceKeys: ["product", "brief"],
        prompt:
          "16:9 店铺首页大促横版 Banner 海报。右侧清晰陈列参考商品作为视觉核心，左侧安排清晰大方的层级排版区域；若上游「活动文案」节点提供了明确文案，则严格逐字清晰排版主标题与副标题，禁止改动数字或编造额外价格与承诺；浅色高质感商业促销视觉氛围，商品比例与包装 Logo 严格保持真实一致。",
      },
      {
        key: "promo-square",
        title: "2. 活动承接方图主图",
        ratio: "1:1",
        sourceKeys: ["product", "brief"],
        prompt:
          "1:1 电商大促活动承接方图主图。商品稳居画面中下方核心位置，四周光线通透有节日焕新氛围而不杂乱，上方清晰呈现上游「活动文案」节点中的核心标题层级（仅使用用户给出的文案，不自行虚构折扣或销量）。严格保留商品真实形态、材质与标识。",
      },
      {
        key: "promo-poster",
        title: "3. 私域社群竖版海报",
        ratio: "3:4",
        sourceKeys: ["product", "brief"],
        prompt:
          "3:4 竖版私域社群与朋友圈分享海报。上方为大气醒目的标题视觉区，严格按上游「活动文案」逐字排版，中下方放置高质感商业光影下的参考商品主体，整体留白均衡、手机端小屏可读性强。严格保持商品真实外观与包装文字准确。",
      },
    ],
  }),
  buildPreset({
    id: "sku-color-variants",
    title: "SKU 批量换色",
    shortLabel: "SKU 批量换色",
    badge: "1 图 → 3 款配色",
    summary: "主款实拍不重拍，改节点颜色词即可批量出 3 款同结构不同配色主图",
    beforeImage: "/demos/ops-workflows/sku-color-variants-before.webp",
    coverImage: "/demos/ops-workflows/sku-color-variants-after.webp",
    beforeTag: "单色主款",
    afterTag: "3款SKU色",
    inputs: [
      {
        key: "product",
        kind: "image",
        title: "主款商品图",
        uploadLabel: "上传主款商品图",
      },
    ],
    steps: [
      {
        key: "sku-cream",
        title: "1. 配色 A · 奶白米色",
        ratio: "1:1",
        sourceKeys: ["product"],
        prompt:
          "基于参考商品图做精准 SKU 换色：将商品主色身替换为高级哑光「奶白米色」（可直接修改此颜色名称），严格保持商品原有几何形状、材质纹理、光影高光、阴影、金属件/按键局部原色、Logo 文字与原背景机位完全一致，不重绘商品结构。",
      },
      {
        key: "sku-obsidian",
        title: "2. 配色 B · 曜石深灰",
        ratio: "1:1",
        sourceKeys: ["product"],
        prompt:
          "基于参考商品图做精准 SKU 换色：将商品主色身替换为沉稳质感「曜石深灰」（可直接修改此颜色名称），严格保持商品原有几何形状、材质高光与细腻肌理、Logo 文字、非改色细节及背景视角完全一致，不改变商品轮廓与比例。",
      },
      {
        key: "sku-sage",
        title: "3. 配色 C · 鼠尾草绿",
        ratio: "1:1",
        sourceKeys: ["product"],
        prompt:
          "基于参考商品图做精准 SKU 换色：将商品主色身替换为低饱和高级「浅鼠尾草绿」（可直接修改此颜色名称），严格保持商品原有造型结构、真实材质反光、阴影关系、Logo 标识与背景角度完全一致，仅变更主体配色。",
      },
    ],
  }),
  buildPreset({
    id: "xiaohongshu-seeding-kit",
    title: "小红书种草套图",
    shortLabel: "小红书种草套图",
    badge: "1 图 → 3 张种草图",
    summary: "普通商品图秒变去广告感 3:4 种草封面、自然光特写与生活内页",
    beforeImage: "/demos/ops-workflows/xiaohongshu-seeding-kit-before.webp",
    coverImage: "/demos/ops-workflows/xiaohongshu-seeding-kit-after.webp",
    beforeTag: "白底原图",
    afterTag: "自然种草",
    inputs: [
      {
        key: "product",
        kind: "image",
        title: "初始商品图",
        uploadLabel: "上传商品图",
      },
    ],
    steps: [
      {
        key: "xhs-cover",
        title: "1. 高点击种草封面",
        ratio: "3:4",
        sourceKeys: ["product"],
        prompt:
          "小红书 3:4 竖版高点击率种草封面实拍图。将参考商品放在真实柔和的日常桌面光影下，构图简洁高级、去重度广告感，画面上方留出清爽空白便于后期贴标题。商品完整清晰，真实还原材质、颜色与包装标识，不自动添加杂乱花字。",
      },
      {
        key: "xhs-closeup",
        title: "2. 自然光实拍氛围特写",
        ratio: "3:4",
        sourceKeys: ["product"],
        prompt:
          "小红书 3:4 竖版博主实拍风特写图。午后温暖自然光打在参考商品细节上，微距景深呈现真实细腻的材质肌理与桌面光影氛围，仿佛手机/微单直出的高质感生活分享照。严格保持商品真实外观与 Logo 准确。",
      },
      {
        key: "xhs-lifestyle",
        title: "3. 真实生活场景内页",
        ratio: "3:4",
        sourceKeys: ["product"],
        prompt:
          "小红书 3:4 竖版生活化种草内页图。参考商品融入整洁有品位的居家或随身生活场景中，搭配 1-2 件克制日常小物营造使用代入感，色彩自然通透不失真。主体清晰突出，严格保持原商品形态、比例与文字。",
      },
    ],
  }),
  buildPreset({
    id: "product-retouch-suite",
    title: "商品精修提质",
    shortLabel: "商品精修提质",
    badge: "1 图 → 3 张精修图",
    summary: "手机直拍也能变大片，自动去瑕疵、重塑商业棚拍光影并强化材质",
    beforeImage: "/demos/ops-workflows/product-retouch-suite-before.webp",
    coverImage: "/demos/ops-workflows/product-retouch-suite-after.webp",
    beforeTag: "手机直拍",
    afterTag: "商业精修",
    inputs: [
      {
        key: "product",
        kind: "image",
        title: "初始商品图",
        uploadLabel: "上传商品图",
      },
    ],
    steps: [
      {
        key: "retouch-studio",
        title: "1. 商业棚拍质感精修",
        ratio: "1:1",
        sourceKeys: ["product"],
        prompt:
          "对参考商品图进行商业级产品精修。去除表面灰尘、指纹、杂乱反光与拍摄瑕疵，优化整体通透度与材质光泽，搭配干净纯粹的高级棚拍浅色背景与柔和自然阴影。严格保留商品原有几何结构、颜色、Logo 与文字细节，不过度锐化失真。",
      },
      {
        key: "retouch-light",
        title: "2. 立体光影高级版",
        ratio: "1:1",
        sourceKeys: ["product"],
        prompt:
          "对参考商品图重塑柔和立体的商业棚拍布光。用精准轮廓光与渐变高光凸显商品立体层次与材质高级感，浅暖灰纯净背景无杂物，底部留有细腻真实接触投影。严格忠于原商品外观、比例与包装标识。",
      },
      {
        key: "retouch-detail",
        title: "3. 工艺材质高清特写",
        ratio: "1:1",
        sourceKeys: ["product"],
        prompt:
          "基于参考商品图输出高清材质精修特写，清晰细腻呈现主体表面肌理、漆面/金属/陶瓷或包装印刷质感，画面洁净锐利、色彩准确还原。不改变商品结构，不添加未经确认的装饰文字或配件。",
      },
    ],
  }),
];

export function operationWorkflowById(id: string | null | undefined): OperationWorkflowPreset | undefined {
  if (!id) return undefined;
  return OPERATION_WORKFLOW_PRESETS.find((preset) => preset.id === id);
}

export type PresetOriginRole = "input" | "brief" | "step";

export function isPresetWorkflowManifest(manifest: ImportedManifest | null | undefined): boolean {
  return !!manifest && manifest.source === "naumi-preset";
}

export function presetOriginRole(
  origin: ImportedManifest["origins"][number] | null | undefined
): PresetOriginRole | null {
  const role = origin?.parameters?.role;
  if (role === "input" || role === "brief" || role === "step") return role;
  return null;
}

export function presetOriginRatio(
  origin: ImportedManifest["origins"][number] | null | undefined
): OperationWorkflowRatio | null {
  const ratio = origin?.parameters?.ratio;
  if (ratio === "1:1" || ratio === "3:4" || ratio === "4:3" || ratio === "16:9" || ratio === "9:16") {
    return ratio;
  }
  return null;
}

export function presetOriginUploadLabel(
  origin: ImportedManifest["origins"][number] | null | undefined
): string | undefined {
  const label = origin?.parameters?.uploadLabel;
  return typeof label === "string" && label.trim() ? label.trim() : undefined;
}

export type PresetWorkflowGroupSummary = {
  presetId: string;
  operationId: string;
  inputIds: string[];
  readyInputIds: string[];
  missingInputIds: string[];
  stepIds: string[];
  stepRatios: Record<string, OperationWorkflowRatio>;
};

export function describePresetWorkflowGroup(
  manifest: ImportedManifest,
  artworks: readonly Artwork[],
  textNodes: readonly CanvasTextNode[]
): PresetWorkflowGroupSummary | null {
  if (!isPresetWorkflowManifest(manifest)) return null;
  const artById = new Map(artworks.map((art) => [art.id, art]));
  const textById = new Map(textNodes.map((node) => [node.id, node]));
  const inputIds: string[] = [];
  const readyInputIds: string[] = [];
  const missingInputIds: string[] = [];
  const stepEntries: Array<{ id: string; order: number; ratio: OperationWorkflowRatio }> = [];

  for (const origin of manifest.origins) {
    const role = presetOriginRole(origin);
    if (role === "input") {
      const art = artById.get(origin.id);
      if (!art) continue;
      inputIds.push(art.id);
      if (art.source === "workflow-placeholder") missingInputIds.push(art.id);
      else readyInputIds.push(art.id);
    } else if (role === "step") {
      const text = textById.get(origin.id);
      if (!text) continue;
      const order = typeof origin.parameters.stepIndex === "number" ? origin.parameters.stepIndex : stepEntries.length;
      stepEntries.push({
        id: text.id,
        order,
        ratio: presetOriginRatio(origin) || "1:1",
      });
    }
  }

  stepEntries.sort((a, b) => a.order - b.order);
  const stepRatios: Record<string, OperationWorkflowRatio> = {};
  for (const entry of stepEntries) stepRatios[entry.id] = entry.ratio;

  return {
    presetId: manifest.presetId || String(manifest.origins[0]?.parameters?.presetId || ""),
    operationId: manifest.operationId,
    inputIds,
    readyInputIds,
    missingInputIds,
    stepIds: stepEntries.map((entry) => entry.id),
    stepRatios,
  };
}
