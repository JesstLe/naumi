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
    title: "竞品爆款模仿",
    shortLabel: "竞品爆款模仿",
    badge: "2 图 + 卖点 → 3 张",
    summary: "传自家商品与竞品爆款图，保留商品外观，一键出无字复刻与自家卖点排版主图",
    beforeImage: "/demos/ops-workflows/bestseller-replicate-before.webp",
    coverImage: "/demos/ops-workflows/bestseller-replicate-after.webp",
    beforeTag: "商品+竞品",
    afterTag: "爆款模仿",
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
        title: "竞品爆款参考图",
        uploadLabel: "上传竞品参考图",
      },
      {
        key: "selling_points",
        kind: "text",
        title: "自家卖点文案（可选）",
        defaultContent:
          "主标题：每日科学营养补给\n核心卖点：优选原料 · 科学配比 · 便携易坚持\n（请替换为自家真实合规卖点，若仅需无字图可留空）",
      },
    ],
    steps: [
      {
        key: "replicate-hero",
        title: "1. 竞品构图无字复刻",
        ratio: "1:1",
        sourceKeys: ["product", "reference"],
        prompt:
          "以第 1 张「我的商品图」作为唯一商品主体，借鉴第 2 张「竞品爆款参考图」的画面构图、机位视角、主体占比、配色氛围与主光方向进行同款商业主图复刻。严格保留第 1 张商品的真实外形、材质、Logo 与包装文字，彻底去除第 2 张参考图中的竞品商品、商标、水印与全部营销文字，使商品与场景自然融合并带有真实接触阴影。",
      },
      {
        key: "replicate-copy",
        title: "2. 竞品版式 + 自家卖点主图",
        ratio: "1:1",
        sourceKeys: ["product", "reference", "selling_points"],
        prompt:
          "以第 1 张「我的商品图」为主体，参考第 2 张「竞品爆款参考图」的整体版式结构、标题位置、视觉层级与配色节奏进行电商主图模仿。彻底移除参考图中的竞品商品、他牌商标与竞品文字；若上游「自家卖点文案」节点提供了文案，则严格逐字按参考版式层级排入自家主标题与卖点，禁止改动数字或凭空编造功效、价格与认证徽标；保持自家商品外观与包装文字清晰无变形。",
      },
      {
        key: "replicate-variant",
        title: "3. 同风格延展副图",
        ratio: "1:1",
        sourceKeys: ["product", "reference"],
        prompt:
          "继续以第 1 张「我的商品图」为主体，延续第 2 张「竞品爆款参考图」的整体色调、布光风格与场景质感，改用略微偏侧的 3/4 视角与更舒展的副图构图，作为同系列商品的承接副图。严格保持第 1 张商品细节真实一致，绝不混入参考图中的竞品标识与无关文字。",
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
    id: "product-template-swap",
    title: "套版产品替换",
    shortLabel: "套版产品替换",
    badge: "2 图 → 3 张换品图",
    summary: "传已排好版的成品套版图与新商品图，保留原背景文案层级，一键无缝换品",
    beforeImage: "/demos/ops-workflows/product-template-swap-before.webp",
    coverImage: "/demos/ops-workflows/product-template-swap-after.webp",
    beforeTag: "套版+新品",
    afterTag: "精准换品",
    inputs: [
      {
        key: "template",
        kind: "image",
        title: "原套版 / 成品底图",
        uploadLabel: "上传原套版图",
      },
      {
        key: "product",
        kind: "image",
        title: "要换入的新商品图",
        uploadLabel: "上传新商品图",
      },
    ],
    steps: [
      {
        key: "swap-exact",
        title: "1. 精准换品（保原版式）",
        ratio: "1:1",
        sourceKeys: ["template", "product"],
        prompt:
          "以第 1 张「原套版/成品底图」为固定画面底版，将其中的原商品主体精准无缝替换为第 2 张「要换入的新商品图」。严格保持第 1 张底图的整体背景、台面、构图位置、标题与卖点排版区域不变；严格保留第 2 张新商品的真实轮廓比例、包装颜色、Logo 与文字清晰准确，自然重建商品边缘光影与底部接触阴影，杜绝生硬贴图感。",
      },
      {
        key: "swap-harmonize",
        title: "2. 换品 + 适配新包装色调",
        ratio: "1:1",
        sourceKeys: ["template", "product"],
        prompt:
          "将第 1 张「原套版/成品底图」中的原商品替换为第 2 张「要换入的新商品图」，保留原有版式骨架与展台结构，同时根据第 2 张新商品的主包装色系自然微调背景渐变、环境反光与氛围色调，使新商品与整张主图浑然一体、高级耐看。严格保持新商品外观与包装文字准确，不新增虚假促销标签。",
      },
      {
        key: "swap-clean",
        title: "3. 换品去字纯净底图",
        ratio: "1:1",
        sourceKeys: ["template", "product"],
        prompt:
          "将第 1 张「原套版/成品底图」中的原商品替换为第 2 张「要换入的新商品图」，完整保留原场景质感、展台光影与主体位置，同时彻底清除第 1 张原图上的所有营销标题、卖点文字与角标，留出干净完整的排版留白区供后续二创。严格还原第 2 张新商品的真实包装细节与全部印刷文字。",
      },
    ],
  }),
  buildPreset({
    id: "packaging-design-suite",
    title: "包装设计提案",
    shortLabel: "包装设计提案",
    badge: "1 图 + 信息 → 4 张提案",
    summary: "上传参考瓶型或初稿并填品牌卖点，一次输出包装概念、3D 样机、套装陈列与白底图",
    beforeImage: "/demos/ops-workflows/packaging-design-suite-before.webp",
    coverImage: "/demos/ops-workflows/packaging-design-suite-after.webp",
    beforeTag: "素胚/初稿",
    afterTag: "3D包装提案",
    inputs: [
      {
        key: "product",
        kind: "image",
        title: "瓶型 / 包装参考图",
        uploadLabel: "上传瓶型或参考图",
      },
      {
        key: "brief",
        kind: "text",
        title: "品牌与包装信息（可修改）",
        defaultContent:
          "品牌名：请替换为真实品牌名\n产品名称：复合营养素软胶囊\n规格：60粒/瓶\n视觉调性：专业干净、浅色高级感、大健康品质信赖感（可直接修改为目标色系与材质）",
      },
    ],
    steps: [
      {
        key: "pkg-concept",
        title: "1. 包装主视觉概念正视图",
        ratio: "1:1",
        sourceKeys: ["product", "brief"],
        prompt:
          "专业商业产品包装概念设计正视图。沿用第 1 张参考图中的容器/盒型结构比例，结合上游「品牌与包装信息」节点中的品牌名、产品名、规格与视觉调性，设计干净高级的商业包装标签与配色层级。字体排版清晰规范、留白克制，仅使用用户提供的真实品牌与品名信息，不编造未经授权的认证徽标或虚假功效宣传。",
      },
      {
        key: "pkg-3d-mockup",
        title: "2. 3D 商业立体包装样机",
        ratio: "1:1",
        sourceKeys: ["product", "brief"],
        prompt:
          "基于第 1 张包装结构与上游「品牌与包装信息」渲染高质感 3D 商业立体包装样机，3/4 轻微仰拍商业棚拍视角。真实呈现哑光纸盒、磨砂玻璃/瓶身、金属瓶盖与精致烫金/压纹印刷细节，浅暖灰纯净棚拍渐变背景搭配立体轮廓光与柔和接触投影，可直接用于新品立项评审。",
      },
      {
        key: "pkg-set-display",
        title: "3. 外盒 + 内瓶套装陈列图",
        ratio: "4:3",
        sourceKeys: ["product", "brief"],
        prompt:
          "4:3 横版新品包装套装商业陈列图。基于第 1 张结构与上游「品牌与包装信息」，在洁净浅色石材展台上完整呈现同系列外包装盒与内瓶/内袋组合陈列，视觉风格与色彩体系高度统一，柔和自然侧逆光呈现细腻材质与空间层次，画面清爽大气。",
      },
      {
        key: "pkg-white-bg",
        title: "4. 规范白底标准商品图",
        ratio: "1:1",
        sourceKeys: ["product", "brief"],
        prompt:
          "基于本套包装设计方案输出 1:1 纯白背景（#FFFFFF）规范正视商品图。包装主体居中完整、占比约 75%，光线均匀清晰、边缘利落，底部仅保留极轻自然接触阴影，无多余道具与营销文字，方便直接用于后续电商主图与详情页工作流。",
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
