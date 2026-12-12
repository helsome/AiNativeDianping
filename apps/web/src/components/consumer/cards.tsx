'use client';

import type { ActionProposal } from '@dianping/contracts';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import {
  dimensionLabel,
  formatRemainingCountdown,
  formatShortClock,
  humanizeDetailText,
  humanizeErrorMessage,
  orderStatusLabel,
  proposalStatusMeta,
  stockSyncLabel,
} from '../../lib/labels';
import { CopyButton, SmoothDisclosure, Spinner } from '../ui/motion';
import { useToast } from '../ui/toast';
import type { BusinessCard } from './schemas';
import {
  orderActionProposalSchema,
  seckillProposalCardSchema,
} from './schemas';

const ugcPublishProposalArgsSchema = z.object({
  title: z.string().trim().min(1),
  content: z.string().trim().min(1),
  images: z.array(z.string().trim().min(1)).default([]),
  verifiedPurchase: z.boolean().optional(),
  shopId: z.string().optional(),
});

export const yuan = (cents: number) => `¥${(cents / 100).toFixed(2)}`;

export function proposalBlocksNewRun(
  proposal: ActionProposal | null,
  now = Date.now(),
) {
  if (!proposal) return false;
  if (
    ['approved', 'executing', 'effect_may_have_completed'].includes(
      proposal.status,
    )
  )
    return true;
  return (
    proposal.status === 'pending' &&
    (!proposal.expiresAt || Date.parse(proposal.expiresAt) > now)
  );
}

export function canDecide(
  proposal: ActionProposal,
  busy: boolean,
  uncertain: boolean,
  now = Date.now(),
) {
  return (
    !busy &&
    !uncertain &&
    proposal.status === 'pending' &&
    (!proposal.expiresAt || Date.parse(proposal.expiresAt) > now)
  );
}

export function BusinessResult({
  card,
  onAsk,
  onSelectShop,
}: {
  card: BusinessCard;
  onAsk: (
    input: string,
    scene?: string,
    metadata?: Record<string, unknown>,
  ) => void;
  onSelectShop?: ((shopId: string) => void) | undefined;
}) {
  const { pushToast } = useToast();

  switch (card.kind) {
    case 'shop_ranking_card':
      return (
        <section className="c-result od-item-enter" data-testid="shop-ranking-card">
          <h3>附近好店 · 评分优先</h3>
          <p className="muted">
            {card.defaultLocationNotice?.includes('默认演示商圈坐标')
              ? '当前按默认商圈为你推荐，开启定位后可按你的实时位置排序。'
              : card.defaultLocationNotice}
          </p>
          {card.emptyReason && <p className="c-gap">{card.emptyReason}</p>}
          {card.rows.map((row) => (
            <article className="c-result-row" key={row.shopId}>
              <strong>{row.name}</strong>
              <span className="tabular">
                ★ {row.scoreOutOfFive} · 人均{' '}
                {row.avgPrice === null ? '未知' : `¥${row.avgPrice}`} ·{' '}
                {row.distanceMeters === null
                  ? '距离未知'
                  : `${Math.round(row.distanceMeters)}m`}
              </span>
              <small>{row.address}</small>
              <div className="c-result-row-actions">
                <button
                  type="button"
                  aria-label={`查看${row.name}优惠券`}
                  data-testid={`ranking-voucher-${row.shopId}`}
                  onClick={() =>
                    onAsk('帮我看看这家店的秒杀券', 'seckill.guarded_buy', {
                      shopId: row.shopId,
                    })
                  }
                >
                  看看优惠 →
                </button>
                {onSelectShop && (
                  <button
                    type="button"
                    className="ghost"
                    aria-label={`在附近列表中选中${row.name}`}
                    onClick={() => onSelectShop(row.shopId)}
                  >
                    定位门店
                  </button>
                )}
              </div>
            </article>
          ))}
        </section>
      );
    case 'dining_plan_card':
      return (
        <section className="c-result od-item-enter" data-testid="dining-plan-card">
          <h3>
            {card.recommendations.length === 0
              ? '暂未找到可核验的聚餐方案'
              : `${card.constraints.partySize} 人聚餐方案`}
          </h3>
          <p>{humanizeDetailText(card.summary)}</p>
          {card.evidenceGaps.map((g) => (
            <p className="c-gap" key={g}>
              待确认项 · {humanizeDetailText(g)}
            </p>
          ))}
          {card.recommendations.map((row) => (
            <article className="c-result-row" key={row.shopId}>
              <div className="c-result-row-head">
                <strong>
                  {row.rank}. {row.name}
                </strong>
                <b className="tabular">
                  {row.voucher
                    ? `预计 ${yuan(row.finalPricePerPersonCents)} / 人`
                    : `原人均 ${yuan(row.listPricePerPersonCents)}`}
                </b>
              </div>
              <small className="tabular">
                {row.voucher && `原人均 ${yuan(row.listPricePerPersonCents)} · `}
                {card.constraints.partySize} 人预计合计{' '}
                {yuan(row.voucher
                  ? row.totalFinalCents
                  : row.listPricePerPersonCents * card.constraints.partySize)}
              </small>
              {row.voucher ? (
                <p className="c-gap">
                  {card.constraints.partySize > 1
                    ? `按每人一张券、同桌可用 ${card.constraints.partySize} 张估算。单次抢购仅一张，请先向门店核实同桌用券规则。`
                    : '按一张券估算，请先向门店核实使用条件。'}
                </p>
              ) : (
                <p className="c-gap">
                  {row.voucherNote ?? '未查到可用券，按门店原人均估算。'}
                </p>
              )}
              <p>{row.reason}</p>
              {row.evidenceGaps.map((g) => (
                <p className="c-gap" key={g}>
                  {humanizeDetailText(g)}
                </p>
              ))}
              {row.citations.map((citation, i) => (
                <SmoothDisclosure
                  key={`${citation.docVersionHash}-${i}`}
                  testId="evidence-citation"
                  ariaLabel={`查看${row.name}证据${i + 1}`}
                  summary={
                    <span>
                      ↗ 证据 {i + 1} ·{' '}
                      {citation.dimensions.map(dimensionLabel).join(' / ')}
                    </span>
                  }
                >
                  <div className="row-center" style={{ justifyContent: 'space-between' }}>
                    <span className="meta">内容版本校验码</span>
                    <CopyButton
                      value={citation.docVersionHash}
                      label="复制校验码"
                      onCopied={() => pushToast('已复制校验码', 'success')}
                    />
                  </div>
                  <code>{citation.docVersionHash}</code>
                  {citation.sourceBlogIds.map((id) => (
                    <a
                      className="c-source"
                      key={id}
                      href={`/notes/${encodeURIComponent(id)}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      查看原探店笔记 #{id} ↗
                    </a>
                  ))}
                  {citation.sourceCommentIds.map((id) => (
                    <span className="c-source" key={id}>
                      评论来源 #{id}
                    </span>
                  ))}
                </SmoothDisclosure>
              ))}
              <div className="c-result-row-actions">
                {row.voucher && row.actionAnchor.voucherId === row.voucher.voucherId && (
                  <button
                    type="button"
                    data-testid="dining-buy"
                    aria-label={`查看${row.name}抢券条件`}
                    onClick={() =>
                      onAsk('预检这张秒杀券', row.actionAnchor.sceneId, {
                        shopId: row.shopId,
                        voucherId: row.actionAnchor.voucherId,
                      })
                    }
                  >
                    查看抢券条件
                  </button>
                )}
                {onSelectShop && (
                  <button
                    type="button"
                    className="ghost"
                    aria-label={`在附近列表中选中${row.name}`}
                    onClick={() => onSelectShop(row.shopId)}
                  >
                    定位门店
                  </button>
                )}
              </div>
            </article>
          ))}
          {card.exclusions.map((item) => (
            <p className="c-gap" key={item.shopId}>
              已排除 {item.name} · {humanizeDetailText(item.detail)}
            </p>
          ))}
          {card.voteOptions && card.voteOptions.length > 1 && (
            <SmoothDisclosure
              ariaLabel="展开候选门店对比"
              summary={<span>候选门店对比（{card.voteOptions.length} 家）</span>}
            >
              {card.voteOptions.map((opt) => (
                <article className="c-result-row" key={opt.shopId}>
                  <div className="c-result-row-head">
                    <strong>{opt.label}</strong>
                    <b className="tabular">
                      {opt.savingsPerPersonCents > 0
                        ? `预计 ${yuan(opt.finalPricePerPersonCents)} / 人`
                        : `原人均 ${yuan(opt.listPricePerPersonCents)}`}
                    </b>
                  </div>
                  <small className="tabular">
                    {card.constraints.partySize} 人预计合计{' '}
                    {yuan(opt.finalPricePerPersonCents * card.constraints.partySize)}
                    {opt.savingsPerPersonCents > 0 && ' · 按每人一张券估算'}
                  </small>
                  <p>亮点：{opt.pros.join('；')}</p>
                  {opt.cons.length > 0 && <p>留意：{opt.cons.join('；')}</p>}
                </article>
              ))}
            </SmoothDisclosure>
          )}
          {card.clarificationChips && card.clarificationChips.length > 0 && (
            <div className="c-chips-row" aria-label="继续细化偏好">
              {card.clarificationChips.map((chip) => (
                <button
                  type="button"
                  key={`${chip.label}-${chip.value}`}
                  className="c-chip"
                  data-testid="clarification-chip"
                  onClick={() => onAsk(chip.value, 'dining.smart_plan')}
                >
                  {chip.label}
                </button>
              ))}
            </div>
          )}
        </section>
      );
    case 'checkin_streak_card':
      return (
        <section className="c-result od-item-enter" data-testid="checkin-streak-card">
          <h3>今天也为生活打个卡 ✓</h3>
          <p className="tabular">
            本月连续签到 <strong>{card.streak.days ?? '暂不可用'}</strong> 天
          </p>
          <p>{card.streak.reason}</p>
          {card.milestone && (
            <p className="tabular">
              下一里程碑 {card.milestone.targetDays} 天，还差{' '}
              {card.milestone.remainingDays} 天（仅作进度提示）。
            </p>
          )}
          {card.suggestions.rows.map((row) =>
            onSelectShop ? (
              <div className="c-result-row" key={row.shopId}>
                <div className="c-result-row-head">
                  <strong>{row.name}</strong>
                  <b className="tabular">★ {row.scoreOutOfFive}</b>
                </div>
                <div className="c-result-row-actions">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => onSelectShop(row.shopId)}
                  >
                    查看门店与优惠 →
                  </button>
                </div>
              </div>
            ) : (
              <p className="tabular" key={row.shopId}>
                {row.name} · ★ {row.scoreOutOfFive}
              </p>
            ),
          )}
        </section>
      );
    case 'feed_digest_card':
      return (
        <section className="c-result od-item-enter" data-testid="feed-digest-card">
          <h3>关注的人，最近去哪儿</h3>
          {card.page.emptyFeed && (
            <p>{card.page.emptyReason ?? '暂时没有新动态'}</p>
          )}
          {card.items.map((item) => (
            <article className="c-result-row" key={item.blogId}>
              <a href={`/notes/${item.blogId}`}>{item.title} ↗</a>
              <small>
                {item.authorName ?? '关注博主'} ·{' '}
                {item.shop?.name ?? '门店资料暂缺'}
              </small>
              {onSelectShop && item.shop?.shopId && (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => onSelectShop(item.shop!.shopId)}
                >
                  查看关联门店 →
                </button>
              )}
            </article>
          ))}
          {card.gaps.map((g) => (
            <p className="c-gap" key={g}>
              {g}
            </p>
          ))}
          {card.cursor.next && (
            <button
              type="button"
              data-testid="digest-next"
              aria-label="读取下一页关注简报"
              onClick={() =>
                onAsk('总结下一页关注动态', 'social.feed_digest', {
                  cursor: {
                    minTime: card.cursor.next!.lastId,
                    offset: card.cursor.next!.offset,
                  },
                })
              }
            >
              继续看看 →
            </button>
          )}
        </section>
      );
    case 'ugc_review_context':
      return (
        <section className="c-result od-item-enter" data-testid="ugc-draft-card">
          <h3>{card.draft.title}</h3>
          <span
            className={`od-badge ${card.orderEvidence.verifiedPurchase ? 'success' : 'neutral'}`}
          >
            {card.orderEvidence.verifiedPurchase
              ? '已核验真实核销'
              : '未核验核销记录'}
          </span>
          <p className="c-prose">{card.draft.content}</p>
          {card.gaps.map((g) => (
            <p className="c-gap" key={g}>
              {g}
            </p>
          ))}
          <small className="muted">
            草稿尚未公开，确认无误后在下方点击「确认发布」才会生效。
          </small>
        </section>
      );
    case 'ugc_review_receipt':
      return (
        <section className="c-result od-item-enter" data-testid="ugc-receipt">
          <h3>探店笔记已发布</h3>
          <p>
            <a href={`/notes/${card.blogId}`}>{card.title} ↗</a>
          </p>
          <div className="c-result-row-actions">
            <button
              type="button"
              className="secondary"
              onClick={() =>
                onAsk('总结我关注的博主最近发的探店', 'social.feed_digest')
              }
            >
              看看关注动态 →
            </button>
          </div>
        </section>
      );
    case 'dining_mystery_box_card': {
      const nextExcluded = Array.from(
        new Set([
          ...card.excludedShopIds,
          ...card.cards.map((item) => item.shopId),
        ]),
      ).slice(-30);
      return (
        <section className="c-result od-item-enter" data-testid="mystery-box-card">
          <div className="c-result-row-head">
            <h3>今天吃什么 · {card.meal}盲盒</h3>
            <span className="od-badge accent">
              {card.location.area ?? '当前商圈'}
            </span>
          </div>
          <p>{card.summary}</p>
          {card.cards.map((item) => (
            <article className="c-result-row" key={`${item.style}-${item.shopId}`}>
              <div className="c-result-row-head">
                <strong>
                  [{item.style}] {item.name}
                </strong>
                {item.voucherSavingsCents ? (
                  <b className="tabular">省 {yuan(item.voucherSavingsCents)}</b>
                ) : null}
              </div>
              <small className="tabular">
                {item.distanceMeters === null
                  ? '距离待定位'
                  : `${Math.round(item.distanceMeters)}m`}
              </small>
              <p>{item.reason}</p>
              <div className="c-result-row-actions">
                <button
                  type="button"
                  data-testid={`mystery-action-${item.shopId}`}
                  onClick={() =>
                    onAsk(
                      item.action.kind === 'voucher'
                        ? '帮我预检这张秒杀券'
                        : '帮我看看这家店的秒杀券',
                      'seckill.guarded_buy',
                      item.action.kind === 'voucher'
                        ? {
                            shopId: item.action.shopId,
                            voucherId: item.action.voucherId,
                          }
                        : { shopId: item.action.shopId },
                    )
                  }
                >
                  {item.action.kind === 'voucher' ? '去看看这张券 →' : '查店内优惠 →'}
                </button>
                {onSelectShop && (
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => onSelectShop(item.shopId)}
                  >
                    定位门店
                  </button>
                )}
              </div>
            </article>
          ))}
          {card.evidenceGaps.map((g) => (
            <p className="c-gap" key={g}>
              {humanizeDetailText(g)}
            </p>
          ))}
          <button
            type="button"
            className="secondary"
            data-testid="mystery-box-reroll"
            onClick={() =>
              onAsk('换一批不重样的推荐', 'dining.mystery_box', {
                excludedShopIds: nextExcluded,
              })
            }
          >
            换一批盲盒 ↻
          </button>
        </section>
      );
    }
    case 'dining_itinerary_card':
      return (
        <section className="c-result od-item-enter" data-testid="itinerary-plan-card">
          <div className="c-result-row-head">
            <h3>半日探店动线 · {card.stops.length} 站</h3>
            <span className="od-badge accent tabular">
              {card.partySize} 人 · 约 {(card.totalDistanceMeters / 1000).toFixed(1)}km
            </span>
          </div>
          <p>{card.summary}</p>
          <p className="tabular meta">
            预计人均 {yuan(card.estimatedTotalPerPersonCents)}（门市{' '}
            {yuan(card.listTotalPerPersonCents)}） · 整单预估{' '}
            {yuan(card.estimatedPartyTotalCents)}
          </p>
          {card.stops.map((stop, idx) => (
            <article className="c-result-row" key={`${stop.stage}-${stop.shopId}`}>
              <div className="c-result-row-head">
                <strong>
                  第 {idx + 1} 站 [{stop.stage}] {stop.name}
                </strong>
                <b className="tabular">{yuan(stop.finalPricePerPersonCents)} / 人</b>
              </div>
              <small className="tabular">
                {stop.distanceFromPreviousMeters === null
                  ? '起点站'
                  : `距上一站 ${stop.distanceFromPreviousMeters}m`}{' '}
                · {stop.hours === 'open' ? '当前营业' : '营业时间待确认'}
                {stop.historicalQueueMention ? ' · 近期笔记提及可能排队' : ''}
              </small>
              {stop.evidenceGaps.map((g) => (
                <p className="c-gap" key={g}>
                  {humanizeDetailText(g)}
                </p>
              ))}
              {(stop.evidenceHash || stop.evidenceSourceIds.length > 0) && (
                <SmoothDisclosure
                  ariaLabel={`查看${stop.name}动线依据`}
                  summary={<span>动线依据与原笔记</span>}
                >
                  {stop.evidenceHash && (
                    <>
                      <div
                        className="row-center"
                        style={{ justifyContent: 'space-between' }}
                      >
                        <span className="meta">内容版本校验码</span>
                        <CopyButton
                          value={stop.evidenceHash}
                          label="复制校验码"
                          onCopied={() => pushToast('已复制校验码', 'success')}
                        />
                      </div>
                      <code>{stop.evidenceHash}</code>
                    </>
                  )}
                  {stop.evidenceSourceIds.map((id) => (
                    <a
                      className="c-source"
                      key={id}
                      href={`/notes/${encodeURIComponent(id)}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      查看原探店笔记 #{id} ↗
                    </a>
                  ))}
                </SmoothDisclosure>
              )}
              <div className="c-result-row-actions">
                <button
                  type="button"
                  onClick={() =>
                    onAsk('帮我看看这家店的秒杀券', 'seckill.guarded_buy', {
                      shopId: stop.shopId,
                    })
                  }
                >
                  查优惠券 →
                </button>
                {onSelectShop && (
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => onSelectShop(stop.shopId)}
                  >
                    定位门店
                  </button>
                )}
              </div>
            </article>
          ))}
          {card.evidenceGaps.map((g) => (
            <p className="c-gap" key={g}>
              {humanizeDetailText(g)}
            </p>
          ))}
          {card.voteOptions.length > 0 && (
            <SmoothDisclosure
              ariaLabel="展开各站备选投票"
              summary={<span>各站备选对比（{card.voteOptions.length} 家）</span>}
            >
              {card.voteOptions.map((opt) => (
                <article className="c-result-row" key={`${opt.stage}-${opt.shopId}`}>
                  <div className="c-result-row-head">
                    <strong>
                      [{opt.stage}] {opt.label}
                    </strong>
                    <b className="tabular">{yuan(opt.finalPricePerPersonCents)} / 人</b>
                  </div>
                  <small className="tabular">
                    原价 {yuan(opt.listPricePerPersonCents)} · 省{' '}
                    {yuan(opt.savingsPerPersonCents)}
                  </small>
                  {opt.pros.length > 0 && <p>亮点：{opt.pros.join('；')}</p>}
                  {opt.cons.length > 0 && <p>留意：{opt.cons.join('；')}</p>}
                </article>
              ))}
            </SmoothDisclosure>
          )}
        </section>
      );
    case 'menu_plan_card': {
      const excludeReasonLabel: Record<
        'unreadable_price' | 'missing_ingredients' | 'dietary_conflict' | 'dietary_context_unavailable',
        string
      > = {
        unreadable_price: '价格不清晰，未纳入预算',
        missing_ingredients: '菜单未标明配料，保守避开',
        dietary_conflict: '含忌口冲突成分，已排除',
        dietary_context_unavailable: '忌口记忆暂不可用，请核对配料',
      };
      return (
        <section className="c-result od-item-enter" data-testid="menu-plan-card">
          <div className="c-result-row-head">
            <h3>{card.shopName} · 菜单点菜建议</h3>
            <span
              className={`od-badge ${
                card.status === 'planned'
                  ? 'success'
                  : card.status === 'no_plan'
                    ? 'warn'
                    : 'neutral'
              }`}
            >
              {card.status === 'planned'
                ? '已匹配点菜方案'
                : card.status === 'no_plan'
                  ? '未能凑齐整单'
                  : '参考模式'}
            </span>
          </div>
          {card.dietaryTerms.length > 0 && (
            <p className="meta">避忌条件：{card.dietaryTerms.join('、')}</p>
          )}
          {card.estimate && (
            <div className="c-result-row">
              <strong>推荐点单组合</strong>
              {card.estimate.portions.map((item) => (
                <div className="c-result-row-head tabular" key={item.name}>
                  <span>
                    {item.name} × {item.quantity}
                  </span>
                  <span>{yuan(item.priceCents * item.quantity)}</span>
                </div>
              ))}
              <small className="tabular">
                菜品小计 {yuan(card.estimate.subtotalCents)}
                {card.estimate.coupon
                  ? ` · 适用「${card.estimate.coupon.title}」减 ${yuan(card.estimate.coupon.savingsCents)}`
                  : ''}
              </small>
              <strong className="tabular">
                预计实付 {yuan(card.estimate.estimatedPayableCents)}
              </strong>
            </div>
          )}
          {!card.estimate && card.recognizedItems.length > 0 && (
            <div className="c-result-row">
              <strong>已识别菜品（{card.recognizedItems.length}）</strong>
              {card.recognizedItems.slice(0, 8).map((item) => (
                <small className="tabular" key={item.name}>
                  {item.name}
                  {item.priceCents !== null ? ` · ${yuan(item.priceCents)}` : ' · 价格待确认'}
                  {item.printedIngredients ? ` (${item.printedIngredients.join('/')})` : ''}
                </small>
              ))}
            </div>
          )}
          {card.excludedItems.length === 1 && (
            <p className="c-gap">
              已排除 {card.excludedItems[0]!.name} ·{' '}
              {excludeReasonLabel[card.excludedItems[0]!.reason]}
            </p>
          )}
          {card.excludedItems.length > 1 && (
            <SmoothDisclosure
              ariaLabel="查看已排除菜品明细"
              summary={
                <span>已自动排除 {card.excludedItems.length} 道风险/存疑菜品</span>
              }
            >
              {card.excludedItems.map((ex) => (
                <p className="c-gap" key={`${ex.name}-${ex.reason}`}>
                  已排除 {ex.name} · {excludeReasonLabel[ex.reason]}
                </p>
              ))}
            </SmoothDisclosure>
          )}
          {card.couponReference.map((coupon) => (
            <article className="c-result-row" key={coupon.voucherId}>
              <div className="c-result-row-head">
                <strong>{coupon.title}</strong>
                <b className="tabular">减 {yuan(coupon.savingsCents)}</b>
              </div>
              <small className="tabular">
                满 {yuan(coupon.minimumSpendCents)} 可用
              </small>
              <button
                type="button"
                onClick={() =>
                  onAsk('帮我预检这张秒杀券', 'seckill.guarded_buy', {
                    shopId: card.shopId,
                    voucherId: coupon.voucherId,
                  })
                }
              >
                去看看这张券 →
              </button>
            </article>
          ))}
          {card.evidenceGaps.map((g) => (
            <p className="c-gap" key={g}>
              {humanizeDetailText(g)}
            </p>
          ))}
        </section>
      );
    }
    case 'order_action_receipt':
      return (
        <section className="c-result od-item-enter" data-testid="order-action-receipt">
          <div className="c-result-row-head">
            <h3>{card.action === 'redeem' ? '订单已核销' : '订单已退款'}</h3>
            <span className="od-badge success">
              {orderStatusLabel(card.status)}
            </span>
          </div>
          <p>{card.summary}</p>
          <small className="meta tabular">
            订单 #{card.orderId} · 时间 {card.actionTime}
          </small>
          <div className="c-actions">
            <button
              type="button"
              className="secondary"
              onClick={() =>
                onAsk(
                  `查询订单 #${card.orderId} 并对账`,
                  card.reconcile.sceneId,
                  card.reconcile.metadata,
                )
              }
            >
              {card.reconcile.label}
            </button>
            {card.review && (
              <button
                type="button"
                onClick={() =>
                  onAsk(
                    '根据刚才的核销记录帮我写探店笔记',
                    card.review!.sceneId,
                    card.review!.metadata,
                  )
                }
              >
                {card.review.label} →
              </button>
            )}
          </div>
        </section>
      );
    case 'order_action_reconciliation':
      return (
        <section className="c-result od-item-enter" data-testid="order-reconciliation-card">
          <div className="c-result-row-head">
            <h3>订单对账 · #{card.orderId}</h3>
            <span className="od-badge accent">
              {orderStatusLabel(card.status)}
            </span>
          </div>
          <p>{card.summary}</p>
          <small className="meta tabular">
            {stockSyncLabel(card.stock.state)}
            {card.stock.mysqlStock !== null ? ` · 剩余 ${card.stock.mysqlStock} 张` : ''}
            {card.stock.redisStock !== null ? ` · 在线库存 ${card.stock.redisStock}` : ''}
          </small>
        </section>
      );
  }
}

export function ProposalCard({
  proposal,
  busy,
  uncertain,
  onDecision,
  onReconcile,
}: {
  proposal: ActionProposal;
  busy: boolean;
  uncertain: boolean;
  onDecision: (decision: 'approve' | 'reject') => void;
  onReconcile: () => void;
}) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!proposal.expiresAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [proposal.expiresAt]);

  const parsed = seckillProposalCardSchema.safeParse(
    proposal.arguments['card'],
  );
  const orderActionParsed = orderActionProposalSchema.safeParse(
    proposal.arguments,
  );
  const financial = proposal.riskLevel === 'financial_write';
  const isOrderAction = orderActionParsed.success;
  const ugcParsed = financial
    ? null
    : ugcPublishProposalArgsSchema.safeParse(proposal.arguments);
  const payloadComplete = financial
    ? parsed.success || isOrderAction
    : Boolean(ugcParsed?.success);
  const permitted = canDecide(proposal, busy, uncertain, now);
  const canSubmitApproval = permitted && payloadComplete;
  const statusMeta = proposalStatusMeta(proposal.status);
  const countdown = formatRemainingCountdown(proposal.expiresAt, now);
  const isUncertainState =
    uncertain || proposal.status === 'effect_may_have_completed';
  const isPendingActive =
    !isUncertainState &&
    proposal.status === 'pending' &&
    !(countdown?.expired ?? false);
  const stripeTone = isUncertainState
    ? 'warn'
    : proposal.status === 'executed'
      ? 'success'
      : proposal.status === 'failed'
        ? 'danger'
        : proposal.status === 'pending'
          ? 'warn'
          : 'neutral';

  return (
    <section
      className={`c-result c-proposal tone-${stripeTone} od-item-enter`}
      data-testid="seckill-proposal-card"
    >
      <div className="c-proposal-head">
        <span className={`od-badge ${statusMeta.tone}`}>
          {isOrderAction
            ? orderActionParsed.data.action === 'redeem'
              ? '核销确认'
              : '退款确认'
            : financial
              ? '抢券确认'
              : '发布确认'}{' '}
          {proposal.status !== 'rejected' && `· ${statusMeta.label}`}
        </span>
        {countdown && isPendingActive && (
          <span
            className="meta tabular"
            title={
              proposal.expiresAt
                ? `截止 ${new Date(proposal.expiresAt).toLocaleString('zh-CN')}`
                : undefined
            }
          >
            请在 {countdown.text} 内确认
            {formatShortClock(proposal.expiresAt)
              ? `（截止 ${formatShortClock(proposal.expiresAt)}）`
              : ''}
          </span>
        )}
      </div>
      <h3>
        {isOrderAction
          ? orderActionParsed.data.voucherTitle
          : financial
            ? parsed.success
              ? parsed.data.title
              : '优惠券抢购确认（详情待补全）'
            : ugcParsed?.success
              ? ugcParsed.data.title
              : String(proposal.arguments['title'] ?? '请确认公开发布')}
      </h3>
      {isOrderAction && (
        <>
          <p className="tabular">
            目录参考价 {yuan(orderActionParsed.data.catalogPayValueCents)}（订单 #{orderActionParsed.data.orderId} · 未记录历史实付金额）
          </p>
          <p>{orderActionParsed.data.voucherRules ?? '暂无特殊限制规则'}</p>
          <p className="c-gap">{orderActionParsed.data.irreversibleNotice}</p>
        </>
      )}
      {financial && !isOrderAction && parsed.success && (
        <>
          <p className="c-price tabular">
            ¥{parsed.data.payValueYuan}{' '}
            <del>¥{parsed.data.actualValueYuan}</del>
          </p>
          <p>{parsed.data.rules ?? '暂无特殊限制规则'}</p>
          <p className="muted">
            {parsed.data.refundPolicy.status === 'unknown'
              ? '退款规则尚未明确，如需了解请联系门店核实。'
              : '退款条件见券规则。'}
          </p>
          <small className="meta tabular">
            当前余量约 {parsed.data.stockAtProposal} 张，正式锁定以点击确认后为准。
          </small>
        </>
      )}
      {!financial && (
        <>
          {ugcParsed?.success && ugcParsed.data.verifiedPurchase !== undefined && (
            <span
              className={`od-badge ${ugcParsed.data.verifiedPurchase ? 'success' : 'neutral'}`}
              style={{ marginBottom: 8 }}
            >
              {ugcParsed.data.verifiedPurchase
                ? '已核验真实到店消费'
                : '未关联核销订单'}
            </span>
          )}
          <p className="c-prose">
            {ugcParsed?.success
              ? ugcParsed.data.content
              : String(proposal.arguments['content'] ?? '')}
          </p>
          {ugcParsed?.success && ugcParsed.data.images.length > 0 && (
            <div className="c-proposal-images" aria-label="拟公开配图">
              {ugcParsed.data.images.map((src, index) => (
                <figure className="c-proposal-thumb" key={`${src}-${index}`}>
                  <img src={src} alt={`探店配图 ${index + 1}`} />
                </figure>
              ))}
            </div>
          )}
        </>
      )}
      {!payloadComplete && isPendingActive && (
        <p className="c-gap" role="alert">
          提案缺少完整确认信息（{financial ? '券价与规则' : '标题与正文'}），为保障安全暂不可批准。
        </p>
      )}
      {!isPendingActive &&
        !isUncertainState &&
        proposal.status === 'pending' &&
        countdown?.expired && (
          <p className="c-gap">本次确认已过期，请重新查看店内好券。</p>
        )}
      {isUncertainState ? (
        <>
          <p className="c-gap" role="alert">
            {financial
              ? '刚才的下单操作可能已经生效。为避免重复下单，禁止重复批准，请先点击下方按钮核对最新记录。'
              : '刚才的发布操作可能已经生效。为避免重复发布笔记，禁止重复批准，请先点击下方按钮核对最新状态。'}
          </p>
          <button
            type="button"
            data-testid="reconcile-order"
            aria-label={financial ? '核对我的订单' : '核对发布状态'}
            disabled={busy}
            onClick={onReconcile}
          >
            {busy ? (
              <>
                <Spinner size={13} />
                <span>正在核对…</span>
              </>
            ) : financial ? (
              '核对我的订单'
            ) : (
              '核对发布状态'
            )}
          </button>
        </>
      ) : isPendingActive ? (
        <div className="c-actions c-actions-split">
          <button
            type="button"
            data-testid="proposal-approve"
            aria-label={
              isOrderAction
                ? orderActionParsed.data.action === 'redeem'
                  ? '确认核销'
                  : '确认退款'
                : financial
                  ? '批准真实下单'
                  : '批准公开发布'
            }
            disabled={!canSubmitApproval}
            onClick={() => onDecision('approve')}
          >
              {busy ? (
                <>
                  <Spinner size={13} />
                  <span>
                    {isOrderAction
                      ? '正在处理…'
                      : financial
                        ? '正在抢购…'
                        : '正在发布…'}
                  </span>
                </>
              ) : isOrderAction ? (
                orderActionParsed.data.action === 'redeem' ? (
                  '确认核销'
                ) : (
                  '确认退款'
                )
              ) : financial ? (
                '确认抢购'
              ) : (
                '确认发布'
              )}
            </button>
            <button
              type="button"
              className="ghost"
              data-testid="proposal-reject"
              aria-label="拒绝此提案"
              disabled={!permitted}
              onClick={() => onDecision('reject')}
            >
              {isOrderAction
                ? '暂不办理'
                : `暂不${financial ? '购买' : '发布'}`}
            </button>
          </div>
      ) : (
        <p className="meta" style={{ marginTop: 12 }}>
          {proposal.status === 'executed'
            ? '已完成本次操作，可在上方查看详细回执。'
            : proposal.status === 'rejected'
              ? isOrderAction
                ? '已取消本次操作，未提交订单变更。'
                : financial
                  ? '已取消本次操作，未扣款也未锁券。'
                  : '已取消本次发布，未公开任何笔记内容。'
              : proposal.status === 'expired'
                ? '本次确认已超时失效，可重新查看店内好券。'
                : proposal.status === 'failed'
                  ? '本次操作未成功完成。'
                  : '正在同步最终执行结果…'}
        </p>
      )}
      {!isUncertainState &&
        ['pending', 'approved', 'executing'].includes(proposal.status) && (
          <button
            type="button"
            className="secondary c-proposal-refresh"
            aria-label="刷新状态与核对记录"
            data-testid="proposal-refresh"
            disabled={busy}
            onClick={onReconcile}
          >
            {busy ? (
              <>
                <Spinner size={13} />
                <span>刷新中…</span>
              </>
            ) : (
              '刷新状态 / 核对记录'
            )}
          </button>
        )}
      {proposal.status !== 'rejected' && proposal.failureReason && (
        <p className="c-gap">{humanizeErrorMessage(proposal.failureReason)}</p>
      )}
    </section>
  );
}
