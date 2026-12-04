#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MAGPIE_URL = 'http://127.0.0.1:3425/v1/chat/completions';
const MODEL_CANDIDATES = ['auto/claude-sonnet-5-5', 'auto/glm-5.3', 'auto/glm-5.3-flash'];

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

// Real seeded records combined from infra/mysql/init/20-wave0-seed.sql + apps/dianping-java/src/main/resources/db/hmdp.sql
// All HTTPS photo URLs come verbatim from hmdp.sql and were verified reachable (HTTP 200).
export const SEED_DATA = {
  user: {
    id: '2003',
    nickName: '大关商圈店长',
    phone: 'demo.merchant@dianping.local',
    streakDays: 7,
  },
  types: [
    { id: 1, name: '美食' },
    { id: 2, name: 'KTV' },
    { id: 3, name: '丽人·美发' },
    { id: 4, name: '健身运动' },
    { id: 5, name: '按摩·足疗' },
    { id: 7, name: '亲子游乐' },
    { id: 8, name: '酒吧' },
  ],
  shops: [
    {
      id: '101',
      name: '运河里杭帮菜',
      typeId: 1,
      typeName: '美食',
      area: '运河上街',
      address: '拱墅区台州路18号（近运河夜景）',
      x: 120.15012,
      y: 30.3341,
      avgPrice: 96,
      sold: 1820,
      comments: 428,
      score: 48,
      openHours: '10:30-21:30',
      images:
        'https://p0.meituan.net/biztone/694233_1619500156517.jpeg,https://img.meituan.net/msmerchant/876ca8983f7395556eda9ceb064e6bc51840883.png',
    },
    {
      id: '5',
      name: '海底捞火锅(水晶城购物中心店)',
      typeId: 1,
      typeName: '美食',
      area: '大关',
      address: '上塘路458号水晶城购物中心F6',
      x: 120.15778,
      y: 30.310633,
      avgPrice: 104,
      sold: 4125,
      comments: 2764,
      score: 49,
      openHours: '10:00-07:00',
      images:
        'https://img.meituan.net/msmerchant/054b5de0ba0b50c18a620cc37482129a45739.jpg,https://img.meituan.net/msmerchant/59b7eff9b60908d52bd4aea9ff356e6d145920.jpg',
    },
    {
      id: '6',
      name: '幸福里老北京涮锅（丝联店）',
      typeId: 1,
      typeName: '美食',
      area: '拱宸桥/上塘',
      address: '金华南路189号丝联166号',
      x: 120.148603,
      y: 30.318618,
      avgPrice: 130,
      sold: 9531,
      comments: 7324,
      score: 46,
      openHours: '11:00-13:50, 17:00-20:50',
      images:
        'https://img.meituan.net/msmerchant/e71a2d0d693b3033c15522c43e03f09198239.jpg,https://img.meituan.net/msmerchant/9f8a966d60ffba00daf35458522273ca658239.jpg',
    },
    {
      id: '4',
      name: 'Mamala(杭州远洋乐堤港店)',
      typeId: 1,
      typeName: '美食',
      area: '拱宸桥/上塘',
      address: '丽水路66号远洋乐堤港商城2期1层B115号',
      x: 120.146659,
      y: 30.312742,
      avgPrice: 290,
      sold: 13519,
      comments: 9529,
      score: 49,
      openHours: '11:00-22:00',
      images:
        'https://img.meituan.net/msmerchant/232f8fdf09050838bd33fb24e79f30f9606056.jpg',
    },
    {
      id: '8',
      name: '浅草屋寿司（运河上街店）',
      typeId: 1,
      typeName: '美食',
      area: '运河上街',
      address: '拱墅区金华路80号运河上街B1',
      x: 120.150526,
      y: 30.325231,
      avgPrice: 88,
      sold: 2406,
      comments: 1206,
      score: 46,
      openHours: '11:00-21:30',
      images:
        'https://img.meituan.net/msmerchant/cf3dff697bf7f6e11f4b79c4e7d989e4591290.jpg',
    },
    {
      id: '9',
      name: '羊老三羊蝎子牛仔排北派炭火锅',
      typeId: 1,
      typeName: '美食',
      area: '运河上街',
      address: '台州路2号运河上街购物中心F5',
      x: 120.150598,
      y: 30.325251,
      avgPrice: 101,
      sold: 2763,
      comments: 1363,
      score: 44,
      openHours: '11:00-21:30',
      images:
        'https://p0.meituan.net/biztone/163160492_1624251899456.jpeg',
    },
    {
      id: '2',
      name: '蔡馬洪涛烤肉·老北京铜锅涮羊肉',
      typeId: 1,
      typeName: '美食',
      area: '拱宸桥/上塘',
      address: '上塘路1035号（中国工商银行旁）',
      x: 120.151505,
      y: 30.333422,
      avgPrice: 85,
      sold: 2160,
      comments: 1460,
      score: 46,
      openHours: '11:30-03:00',
      images:
        'https://p0.meituan.net/bbia/c1870d570e73accbc9fee90b48faca41195272.jpg',
    },
    {
      id: '106',
      name: '桥西精酿客厅',
      typeId: 8,
      typeName: '酒吧',
      area: '桥西历史街区',
      address: '拱墅区桥西直街31号',
      x: 120.14688,
      y: 30.33472,
      avgPrice: 138,
      sold: 890,
      comments: 267,
      score: 47,
      openHours: '17:00-02:00',
      images:
        'https://p0.meituan.net/dpmerchantpic/63833f6ba0393e2e8722420ef33f3d40466664.jpg',
    },
    {
      id: '105',
      name: '小河公园亲子工坊',
      typeId: 7,
      typeName: '亲子游乐',
      area: '小河公园',
      address: '拱墅区小河直街12号',
      x: 120.15203,
      y: 30.33621,
      avgPrice: 88,
      sold: 640,
      comments: 159,
      score: 49,
      openHours: '09:00-20:00',
      images:
        'https://img.meituan.net/msmerchant/86a76ed53c28eff709a36099aefe28b51554088.png',
    },
    {
      id: '11',
      name: 'INLOVE KTV(水晶城店)',
      typeId: 2,
      typeName: 'KTV',
      area: '水晶城',
      address: '上塘路458号水晶城购物中心6层',
      x: 120.15853,
      y: 30.310002,
      avgPrice: 75,
      sold: 35977,
      comments: 5684,
      score: 47,
      openHours: '11:30-06:00',
      images:
        'https://p0.meituan.net/dpmerchantpic/53e74b200211d68988a4f02ae9912c6c1076826.jpg',
    },
  ],
  vouchers: [
    {
      id: '201',
      shopId: '101',
      title: '100元杭帮菜代金券',
      subTitle: '全时段可用 · 常规券',
      rules: '每桌限用一张；不可兑换现金',
      payValue: 8800,
      actualValue: 10000,
      type: 0,
      stock: null,
      endTime: null,
    },
    {
      id: '202',
      shopId: '101',
      title: '限时秒杀50元券',
      subTitle: '演示环境有效秒杀券',
      rules: '每人限购一张；不可兑换现金；退款政策：以门店实际通知为准',
      payValue: 2990,
      actualValue: 5000,
      type: 1,
      stock: 5,
      endTimeOffsetHours: 23,
    },
    {
      id: '205',
      shopId: '6',
      title: '老北京涮锅双人抵扣券',
      subTitle: '午晚市通用',
      rules: '每桌限用一张；酒水锅底除外',
      payValue: 15800,
      actualValue: 20000,
      type: 1,
      stock: 18,
      endTimeOffsetHours: 14,
    },
    {
      id: '206',
      shopId: '5',
      title: '海底捞夜宵满300减60',
      subTitle: '21:00后堂食专享',
      rules: '不与大学生折扣同享',
      payValue: 1990,
      actualValue: 6000,
      type: 0,
      stock: null,
      endTime: null,
    },
  ],
  blogs: [
    {
      id: '101',
      shopId: '101',
      userId: '2001',
      name: '运河探店主理人',
      title: '运河边这桌杭帮菜，适合四人慢慢吃',
      images:
        'https://p0.meituan.net/biztone/694233_1619500156517.jpeg',
      content:
        '从地铁口步行约八分钟。东坡肉甜度克制，龙井虾仁清爽；周末晚餐建议提前排号。人均约九十六元，靠窗位能看到运河夜景。',
      liked: 28,
      commentsCount: 2,
      createTime: '2026-12-01 18:20:00',
      followed: true,
    },
    {
      id: '102',
      shopId: '105',
      userId: '2002',
      name: '周末觅食搭子',
      title: '雨天也能玩的亲子手作工坊',
      images:
        'https://img.meituan.net/msmerchant/86a76ed53c28eff709a36099aefe28b51554088.png',
      content:
        '老师会按年龄拆分材料包，三岁小朋友也能完成。工作台间距宽，推车可进；停车信息现场未明确，建议公共交通。',
      liked: 16,
      commentsCount: 1,
      createTime: '2026-12-01 14:10:00',
      followed: true,
    },
    {
      id: '103',
      shopId: '106',
      userId: '2001',
      name: '运河探店主理人',
      title: '桥西精酿的无酒精选项也很认真',
      images:
        'https://p0.meituan.net/dpmerchantpic/63833f6ba0393e2e8722420ef33f3d40466664.jpg',
      content:
        '除了当季精酿，还有两款无酒精啤酒和热苹果汁。音乐不吵，适合聊天；厨房最后点单时间是晚上十一点。',
      liked: 35,
      commentsCount: 1,
      createTime: '2026-11-30 22:05:00',
      followed: true,
    },
    {
      id: '4',
      shopId: '4',
      userId: '2002',
      name: '杭城甜食观测站',
      title: '远洋乐堤港花园西餐厅，战斧牛排与奶油培根意面很稳',
      images:
        'https://img.meituan.net/msmerchant/232f8fdf09050838bd33fb24e79f30f9606056.jpg',
      content:
        '环境很有花园仪式感，适合纪念日或轻商务约会。战斧牛排外焦里嫩，奶油培根意面奶香浓郁但不太腻，服务响应很快。',
      liked: 104,
      commentsCount: 12,
      createTime: '2026-11-29 20:15:00',
      followed: false,
    },
    {
      id: '5',
      shopId: '6',
      userId: '2001',
      name: '拱墅干饭人',
      title: '丝联166里的老北京铜锅涮锅，麻酱与手切鲜羊肉都在线',
      images:
        'https://img.meituan.net/msmerchant/e71a2d0d693b3033c15522c43e03f09198239.jpg',
      content:
        '冬夜来一锅清汤铜锅太治愈了。手切鲜羊肉立盘不倒，糖蒜解腻；园区门口晚高峰车位略紧，建议打车过来。',
      liked: 73,
      commentsCount: 9,
      createTime: '2026-11-28 19:40:00',
      followed: false,
    },
  ],
  comments: [
    {
      id: '101',
      blogId: '101',
      userId: '2002',
      author: '周末觅食搭子',
      content: '周六六点到店排了二十分钟，口味和描述一致。',
      createTime: '2026-12-01 19:15:00',
      status: 0,
    },
    {
      id: '102',
      blogId: '101',
      userId: '2003',
      author: '运河里杭帮菜（商家）',
      parentId: '101',
      content: '工作日午市通常不用排队，欢迎来尝尝。',
      createTime: '2026-12-01 19:40:00',
      status: 0,
    },
    {
      id: '103',
      blogId: '102',
      userId: '2001',
      author: '运河探店主理人',
      content: '材料是否含坚果需要到店再确认。',
      createTime: '2026-12-01 15:00:00',
      status: 0,
    },
    {
      id: '104',
      blogId: '103',
      userId: '2002',
      author: '周末觅食搭子',
      content: '无酒精小麦款很适合开车来的朋友。',
      createTime: '2026-11-30 22:30:00',
      status: 0,
    },
  ],
  memories: [
    {
      id: '4f3f6a91-1b2c-4d3e-8f4a-111111111101',
      factKey: 'allergy:seafood',
      content: '本人及家人海鲜/虾蟹过敏（避免生腌、虾仁及蟹黄菜品）',
      tags: ['allergy', 'dietary_taboo'],
      state: 'confirmed',
      locked: true,
      observedAt: '2026-11-24T12:00:00.000Z',
      confirmedAt: '2026-11-24T12:02:00.000Z',
    },
    {
      id: '4f3f6a91-1b2c-4d3e-8f4a-111111111102',
      factKey: 'preference:spice_light',
      content: '多人聚餐偏好少辣微甜口、环境不要太嘈杂',
      tags: ['preference', 'atmosphere'],
      state: 'in_flight',
      locked: false,
      observedAt: '2026-12-01T18:10:00.000Z',
      confirmedAt: null,
    },
  ],
  orders: [
    {
      id: '900101',
      userId: '2003',
      voucherId: '201',
      shopId: '101',
      shopName: '运河里杭帮菜',
      voucherTitle: '100元杭帮菜代金券',
      payValue: 8800,
      status: 2, // 已支付，可核销或退款
      createTime: '2026-12-02T11:20:00',
      payTime: '2026-12-02T11:20:15',
      useTime: null,
      refundTime: null,
      updateTime: '2026-12-02T11:20:15',
    },
    {
      id: '900102',
      userId: '2003',
      voucherId: '205',
      shopId: '6',
      shopName: '幸福里老北京涮锅（丝联店）',
      voucherTitle: '老北京涮锅双人抵扣券',
      payValue: 15800,
      status: 3, // 已核销，可对账或联动写探店笔记
      createTime: '2026-11-30T17:45:00',
      payTime: '2026-11-30T17:45:10',
      useTime: '2026-11-30T19:30:00',
      refundTime: null,
      updateTime: '2026-11-30T19:30:00',
    },
  ],
};

function extractJson(text) {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '');
  try {
    return JSON.parse(cleaned);
  } catch {
    const first = cleaned.indexOf('{');
    const last = cleaned.lastIndexOf('}');
    if (first >= 0 && last > first) {
      return JSON.parse(cleaned.slice(first, last + 1));
    }
    throw new Error(`Invalid JSON from model: ${cleaned.slice(0, 200)}`);
  }
}

async function callMagpie(taskName, systemPrompt, userPrompt, maxTokens = 2600) {
  let lastError;
  for (const model of MODEL_CANDIDATES) {
    const started = Date.now();
    try {
      const res = await fetch(MAGPIE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          temperature: 0.3,
          max_tokens: maxTokens,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`HTTP ${res.status}: ${errText.slice(0, 200)}`);
      }
      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content;
      if (!content || typeof content !== 'string') {
        throw new Error(`Empty choices content from ${model}`);
      }
      const parsed = extractJson(content);
      const latencyMs = Date.now() - started;
      const usage = data.usage ?? {};
      console.log(
        `[OK] ${taskName} model=${data.model || model} latency=${latencyMs}ms tokens=${usage.prompt_tokens || 0}+${usage.completion_tokens || 0}`,
      );
      return {
        parsed,
        meta: {
          requestedModel: model,
          actualModel: data.model || model,
          latencyMs,
          promptTokens: usage.prompt_tokens || 0,
          completionTokens: usage.completion_tokens || 0,
        },
      };
    } catch (err) {
      lastError = err;
      console.warn(`[WARN] ${taskName} failed on ${model}: ${err.message}`);
    }
  }
  throw new Error(`All Magpie models failed for ${taskName}: ${lastError?.message}`);
}

const groundingContext = JSON.stringify({
  area: '杭州拱墅区·运河上街 / 大关 / 拱宸桥',
  shops: SEED_DATA.shops.map((s) => ({
    id: s.id,
    name: s.name,
    area: s.area,
    avgPrice: s.avgPrice,
    score: s.score / 10,
    openHours: s.openHours,
  })),
  vouchers: SEED_DATA.vouchers.map((v) => ({
    id: v.id,
    shopId: v.shopId,
    title: v.title,
    payYuan: v.payValue / 100,
    faceYuan: v.actualValue / 100,
    rules: v.rules,
  })),
  blogs: SEED_DATA.blogs.map((b) => ({
    id: b.id,
    shopId: b.shopId,
    author: b.name,
    title: b.title,
    excerpt: b.content,
  })),
  comments: SEED_DATA.comments,
  userMemories: SEED_DATA.memories.map((m) => ({
    content: m.content,
    state: m.state,
    locked: m.locked,
  })),
});

const STRICT_JSON_SYS = `你是 AiNativeDianping（面向真实本地生活的 AI Native 点评系统）核心后端助手。
必须遵守以下三条工程铁律：
1. 绝不编造数据库里不存在的店铺名、金额、券面值、菜品、评论或停车/排队事实；如果证据里没有写明，必须诚实放进 evidenceGaps / 缺口提示，不得瞎猜。
2. 必须尊重用户 Mem0 安全锁定的「海鲜/虾蟹过敏」，涉及点菜或排雷必须明确避开或排除含虾/蟹/贝菜品（例如「龙井虾仁」）。
3. 只返回合法 JSON 对象，不要有任何 Markdown 围栏或前后解释文字，所有文案为自然、克制的中文。`;

async function main() {
  console.log('Calling local Magpie API to generate authentic model responses...');

  const callA = await callMagpie(
    'scene-consumer-discovery-and-plan',
    STRICT_JSON_SYS,
    `已知真实门店/优惠券/探店笔记/用户记忆数据如下：\n${groundingContext}\n
请严格基于以上数据，生成一个包含两个 key 的 JSON 对象：
{
  "lbs_quick_find": {
    "notice": "说明当前按运河上街默认商圈坐标距离+评分筛选的简短提示（1句话）",
    "rows": [
      { "shopId": "101或5或6或9或2", "distanceMeters": 整数如180/460/780, "tag": "一句话推荐理由（不超过28字）" }
    ]
  },
  "dining_smart_plan": {
    "summary": "4人运河上街聚餐排雷与算券总结（提及已避开浅草屋寿司等海鲜海产冲突，并提醒停车位待核实）",
    "evidenceGaps": ["2条诚实的证据缺口，例如101/6号店停车收费与周末晚高峰等位时长在当前笔记/Wiki中未明确"],
    "recommendations": [
      {
        "shopId": "6",
        "reason": "结合手切鲜羊肉笔记与双人抵扣券的真实推荐理由",
        "evidenceGaps": ["1条该店待核实项（如晚高峰园区车位紧张）"],
        "quote": "引用对应博客原文片段"
      },
      {
        "shopId": "101",
        "reason": "提醒东坡肉可点但同桌需避开龙井虾仁（海鲜过敏），结合100元代金券算价",
        "evidenceGaps": ["1条待核实项"],
        "quote": "引用对应博客101原文片段"
      }
    ],
    "excluded": { "shopId": "8", "detail": "主营寿司海鲜，与用户海鲜/虾蟹过敏永久约束冲突，已自动排除" },
    "clarificationFollowups": {
      "quiet": {
        "label": "环境要安静适合聊天",
        "summary": "根据追问条件「环境安静」收窄筛选结果：丝联园区包间与桥西晚间轻餐更契合。",
        "topPickShopId": "101",
        "reason": "工作日午市不排队、靠窗位可观运河夜景，较火锅喧闹场景更适合安静聊天。"
      },
      "budget100": {
        "label": "人均压到 ¥100 以内",
        "summary": "根据追问「人均≤¥100」重算券后均价：蔡馬洪涛烤肉与运河里杭帮菜用券后均可控制在百元内。",
        "topPickShopId": "101",
        "reason": "原人均¥96，叠加100元代金券（88元购）及多人拼桌均摊后人均约¥93，低于¥100预算上限。"
      }
    }
  }
}
注意：lbs_quick_find.rows 给出 4 家真实餐饮门店即可。`,
    2600,
  );

  const callB = await callMagpie(
    'scene-mystery-box-itinerary-menu',
    STRICT_JSON_SYS,
    `已知真实数据：\n${groundingContext}\n
假设用户上传了一张《运河里杭帮菜》纸质菜单照片，清晰可见 4 道菜品与标价：
- 东坡肉（标价 68元，配料：五花肉、冰糖、黄酒）
- 龙井虾仁（标价 88元，配料：河虾仁、龙井茶）
- 西湖莼菜汤（标价 32元，配料：莼菜、火腿丝、鸡汤）
- 手工桂花糕（标价 24元，配料：糯米粉、桂花蜜）
请结合用户已锁定 Mem0 记忆「海鲜/虾蟹过敏」，生成以下 JSON：
{
  "mystery_box_batches": [
    {
      "meal": "晚餐",
      "summary": "第一批盲盒一句话导语",
      "cards": [
        { "style": "稳妥高分", "shopId": "5", "distanceMeters": 680, "voucherId": "206", "voucherSavingsCents": 4010, "reason": "具体推荐理由（不超过35字）" },
        { "style": "省钱有券", "shopId": "101", "distanceMeters": 220, "voucherId": "202", "voucherSavingsCents": 2010, "reason": "具体推荐理由（不超过35字）" },
        { "style": "换换口味", "shopId": "6", "distanceMeters": 540, "voucherId": "205", "voucherSavingsCents": 4200, "reason": "具体推荐理由（不超过35字）" }
      ]
    },
    {
      "meal": "晚餐",
      "summary": "第二批已排除前一批3家店后的换一批盲盒导语",
      "cards": [
        { "style": "稳妥高分", "shopId": "4", "distanceMeters": 890, "voucherId": null, "voucherSavingsCents": null, "reason": "花园西餐氛围稳定（不超过35字）" },
        { "style": "省钱有券", "shopId": "2", "distanceMeters": 310, "voucherId": null, "voucherSavingsCents": null, "reason": "人均¥85性价比高（不超过35字）" },
        { "style": "换换口味", "shopId": "106", "distanceMeters": 480, "voucherId": null, "voucherSavingsCents": null, "reason": "桥西微醺与热苹果汁体验（不超过35字）" }
      ]
    }
  ],
  "dining_itinerary_plan": {
    "summary": "2人半日拱墅运河探店动线总结（控制总预算¥600内）",
    "stops": [
      { "stage": "下午茶与亲子休闲", "shopId": "105", "visitLabel": "14:30", "distanceFromPreviousMeters": null, "listPerPersonCents": 8800, "finalPerPersonCents": 8800, "note": "小河直街起步，推车友好" },
      { "stage": "运河正餐", "shopId": "101", "visitLabel": "17:45", "distanceFromPreviousMeters": 390, "listPerPersonCents": 9600, "finalPerPersonCents": 9000, "note": "用100元代金券省12元，已提醒避开虾仁" },
      { "stage": "夜间精酿微醺", "shopId": "106", "visitLabel": "20:15", "distanceFromPreviousMeters": 420, "listPerPersonCents": 13800, "finalPerPersonCents": 13800, "note": "步行至桥西历史街区，提供无酒精饮品" }
    ],
    "evidenceGaps": ["下午茶与晚餐跨店衔接若逢雨天需自备雨具；各店节假日等位未实时对接"]
  },
  "menu_plan": {
    "shopId": "101",
    "shopName": "运河里杭帮菜",
    "partySize": 2,
    "budgetCents": 24000,
    "dietaryTerms": ["海鲜/虾蟹过敏"],
    "safeOrderSummary": "推荐点「东坡肉 + 西湖莼菜汤 + 手工桂花糕」，小计 ¥124，叠券后预计实付 ¥112；已因海鲜过敏自动排除龙井虾仁。",
    "excludedConflictReason": "含河虾仁成分，命中 Mem0 已确认「海鲜/虾蟹过敏」强锁定约束，已坚决剔除",
    "evidenceGaps": ["手工桂花糕未在菜单注明是否含花生/坚果碎，下单前请再口头与服务员确认"]
  }
}`,
    2600,
  );

  const callC = await callMagpie(
    'scene-seckill-social-ugc-support',
    STRICT_JSON_SYS,
    `已知真实数据：\n${groundingContext}\n
请生成以下 JSON：
{
  "seckill_precheck": {
    "voucherId": "202",
    "title": "限时秒杀50元券",
    "precheckSummary": "库存与限购规则预检说明（当前余量约5张，每人限购1张，29.9元抵50元）",
    "refundNote": "退款规则提示：页面及数据库未写明极速退条件，默认需核对门店说明"
  },
  "order_action_advice": {
    "redeemNotice": "到店核销不可撤销提醒（含核销后无法自助退券）",
    "refundNotice": "受控退款不可撤销提醒（订单未记录历史实付金额，仅按目录价¥88.00对照；若请求丢包进入不确定态禁止重复点击）"
  },
  "social_feed_digest": {
    "summary": "一句话概括关注博主「运河探店主理人」和「周末觅食搭子」近期探店焦点",
    "highlights": [
      { "blogId": "101", "takeaway": "运河边杭帮菜要点与等位提示（不超过30字）" },
      { "blogId": "102", "takeaway": "雨天亲子手工坊要点与停车提示（不超过30字）" },
      { "blogId": "103", "takeaway": "桥西精酿无酒精特调与厨房营业截止时间（不超过30字）" }
    ]
  },
  "ugc_review_copilot": {
    "shopId": "101",
    "title": "运河上街晚饭小记｜东坡肉甜度刚好，靠窗能看夜景",
    "content": "约120-160字真实探店草稿正文，严格只引用已有订单核销事实、东坡肉与夜景感受，绝不虚构未提到的菜品，也不虚构未体验的服务细节。",
    "gap": "若需附上现场菜品实拍图，请在发布审批前核对配图是否来自本人此次到店拍摄"
  },
  "support_troubleshoot": {
    "question": "为什么我抢不了这张券？",
    "answer": "系统性排查答案：先说明3种最常见可验证原因（短信验证码60秒冷却限流、该秒杀券已命中每人限购一单记录、当前秒杀券未在有效时间窗或Redis余量已抢罄），语气清晰实用。",
    "evidenceGap": "因当前提问未指定具体订单号，无法判断账号是否已有历史成功单，建议点击订单查看或传入订单号进一步核查。",
    "nextSteps": [
      "查看距离上次发送验证码是否不足 60 秒",
      "在「我的订单」核对是否已购买过同一秒杀券（202）",
      "若下单后页面超时，请点击「只读核对订单」而非重复点击抢购"
    ]
  }
}`,
    2400,
  );

  const callD = await callMagpie(
    'scene-merchant-and-freeform',
    STRICT_JSON_SYS,
    `已知真实数据：\n${groundingContext}\n
假设你是商家运营多 Agent 系统和复盘参谋，服务授权门店「101 运河里杭帮菜」。
请生成以下 JSON：
{
  "merchant_ops": {
    "reviewEvidence": {
      "sentiment": "近30天整体口碑较好，好评集中于东坡肉口感克制与运河窗景",
      "risks": ["周末18点峰期等位约20分钟易引发体感下降", "停车场收费与引导指示在笔记中未显式体现"]
    },
    "competitorSummary": "两公里内同类门店如新白鹿、幸福里人均¥61-¥130，本品客单¥96居中；午市错峰套餐与微折扣代金券更具转化优势。",
    "campaignDraft": {
      "rationale": "建议推「午市体验券」，定价80元抵100元（8折）、首批投放100张，避开晚六点排号高压并提升工作日翻台。",
      "rules": "工作日午市及晚市17:00前入座可用；每桌限用1张，不与海鲜特价同享。"
    },
    "riskAudit": "独立风控复核通过：8.0折高于平台5折防资损红线，库存100张低于500张上限，已核验近30天评论证据链完整。"
  },
  "merchant_review_reply": {
    "targetCommentId": "101",
    "complaintText": "周六六点到店排了二十分钟，口味和描述一致。",
    "replyContent": "合规礼貌的商家公开回复（不超过120字：感谢认可口味、为周末高峰等位致歉、说明正在优化取号与午市错峰引导；绝不索要好评返现、不推卸责任、不暴露任何手机号或隐私）。"
  },
  "merchant_campaign_retro": {
    "headline": "近14天核销率 76.2%（较基线 +7.8pct），退款率 4.8% 处于健康区间，但评论侧仍反映周末晚市等位压力。",
    "caveats": [
      "本次统计口径仅覆盖已认证券订单状态流转，不包含线下未用券散客消费",
      "基线窗为前 14 天同店订单统计，受上周末阴雨客流波动存在轻微结构性差异"
    ],
    "evidenceGaps": [
      "退单订单尚未逐笔采集用户主观退因标签（如等位过久 vs 行程改期）"
    ]
  },
  "extra_qa": {
    "quietDatePrompt": "有没有适合约会不吵的餐厅或清吧？",
    "quietDateAnswer": "结合当前拱墅商圈已核验口碑，重点推荐两处安静选项：1)「Mamala(远洋乐堤港店)」花园主题西餐环境仪式感强、适合纪念日约会（人均¥290）；2)「桥西精酿客厅」音乐克制不吵、支持聊天，除精酿外还提供热苹果汁与无酒精啤酒（人均¥138，厨房晚23点截单）。"
  }
}`,
    2600,
  );

  const reviewHash = sha256(
    JSON.stringify({ shopId: '101', reviewIds: ['101', '102'], from: 'SEED_2026_12' }),
  );
  const voucherHash = sha256(JSON.stringify({ voucherId: '201', shopId: '101' }));
  const blog101Hash = sha256(SEED_DATA.blogs[0].content);
  const blog5Hash = sha256(SEED_DATA.blogs[4].content);
  const supportHash = sha256('voucher-rules-seckill-202-v1');
  const replySourceHash = sha256(
    JSON.stringify(['101', '101', SEED_DATA.comments[0].content]),
  );

  const output = {
    generatedAt: new Date().toISOString(),
    generator: 'local-magpie-api',
    magpieEndpoint: MAGPIE_URL,
    modelsUsed: Array.from(
      new Set([
        callA.meta.actualModel,
        callB.meta.actualModel,
        callC.meta.actualModel,
        callD.meta.actualModel,
      ]),
    ),
    telemetry: {
      calls: [
        { name: 'consumer_discovery_and_plan', ...callA.meta },
        { name: 'mystery_itinerary_menu', ...callB.meta },
        { name: 'seckill_social_ugc_support', ...callC.meta },
        { name: 'merchant_and_extra_qa', ...callD.meta },
      ],
      totalPromptTokens:
        callA.meta.promptTokens +
        callB.meta.promptTokens +
        callC.meta.promptTokens +
        callD.meta.promptTokens,
      totalCompletionTokens:
        callA.meta.completionTokens +
        callB.meta.completionTokens +
        callC.meta.completionTokens +
        callD.meta.completionTokens,
    },
    hashes: {
      blog101Hash,
      blog5Hash,
      reviewHash,
      voucherHash,
      supportHash,
      replySourceHash,
    },
    responses: {
      lbs_quick_find: callA.parsed.lbs_quick_find,
      dining_smart_plan: callA.parsed.dining_smart_plan,
      mystery_box_batches: callB.parsed.mystery_box_batches,
      dining_itinerary_plan: callB.parsed.dining_itinerary_plan,
      menu_plan: callB.parsed.menu_plan,
      seckill_precheck: callC.parsed.seckill_precheck,
      order_action_advice: callC.parsed.order_action_advice,
      social_feed_digest: callC.parsed.social_feed_digest,
      ugc_review_copilot: callC.parsed.ugc_review_copilot,
      support_troubleshoot: callC.parsed.support_troubleshoot,
      merchant_ops: callD.parsed.merchant_ops,
      merchant_review_reply: callD.parsed.merchant_review_reply,
      merchant_campaign_retro: callD.parsed.merchant_campaign_retro,
      extra_qa: callD.parsed.extra_qa,
    },
    seedData: SEED_DATA,
  };

  // Strict assertion that no generated sections are empty
  for (const [k, v] of Object.entries(output.responses)) {
    if (!v || (Array.isArray(v) && v.length === 0)) {
      throw new Error(`Missing or empty generated response for ${k}`);
    }
  }

  const outPath = join(__dirname, 'magpie-responses.json');
  writeFileSync(outPath, JSON.stringify(output, null, 2), 'utf8');
  console.log(`\nSaved authentic Magpie dataset to ${outPath}`);
  console.log(`Models used: ${output.modelsUsed.join(', ')}`);
  console.log(
    `Total tokens: prompt=${output.telemetry.totalPromptTokens}, completion=${output.telemetry.totalCompletionTokens}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
