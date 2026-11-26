'use client';

import type { ActionProposal } from '@dianping/contracts';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import {
  dimensionLabel,
  formatRemainingCountdown,
  formatShortClock,
  humanizeDetailText,
  proposalStatusMeta,
} from '../../lib/labels';
import { CopyButton, SmoothDisclosure, Spinner } from '../ui/motion';
import { useToast } from '../ui/toast';
import type { BusinessCard } from './schemas';
import { seckillProposalCardSchema } from './schemas';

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
}: {
  card: BusinessCard;
  onAsk: (
    input: string,
    scene?: string,
    metadata?: Record<string, unknown>,
  ) => void;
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
            </article>
          ))}
        </section>
      );
    case 'dining_plan_card':
      return (
        <section className="c-result od-item-enter" data-testid="dining-plan-card">
          <h3>这次组局，有据可依</h3>
          <p>{card.summary}</p>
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
                  {yuan(row.finalPricePerPersonCents)} / 人
                </b>
              </div>
              <small className="tabular">
                原价 {yuan(row.listPricePerPersonCents)} · 节省{' '}
                {yuan(row.savingsPerPersonCents)}
              </small>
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
              <button
                type="button"
                data-testid="dining-buy"
                aria-label={`预检${row.name}优惠券`}
                onClick={() =>
                  onAsk('预检这张秒杀券', row.actionAnchor.sceneId, {
                    shopId: row.shopId,
                    ...(row.actionAnchor.voucherId
                      ? { voucherId: row.actionAnchor.voucherId }
                      : {}),
                  })
                }
              >
                {row.actionAnchor.label}
              </button>
            </article>
          ))}
          {card.exclusions.map((item) => (
            <p className="c-gap" key={item.shopId}>
              已排除 {item.name} · {humanizeDetailText(item.detail)}
            </p>
          ))}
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
          {card.suggestions.rows.map((row) => (
            <p className="tabular" key={row.shopId}>
              {row.name} · ★ {row.scoreOutOfFive}
            </p>
          ))}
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
          <a href={`/notes/${card.blogId}`}>{card.title} ↗</a>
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
  const [confirmed, setConfirmed] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!proposal.expiresAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [proposal.expiresAt]);

  const parsed = seckillProposalCardSchema.safeParse(
    proposal.arguments['card'],
  );
  const financial = proposal.riskLevel === 'financial_write';
  const ugcParsed = financial
    ? null
    : ugcPublishProposalArgsSchema.safeParse(proposal.arguments);
  const payloadComplete = financial
    ? parsed.success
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
          {financial ? '抢券确认' : '发布确认'} · {statusMeta.label}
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
        {financial
          ? parsed.success
            ? parsed.data.title
            : '优惠券抢购确认（详情待补全）'
          : ugcParsed?.success
            ? ugcParsed.data.title
            : String(proposal.arguments['title'] ?? '请确认公开发布')}
      </h3>
      {financial && parsed.success && (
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
        <>
          <label className="c-check">
            <input
              type="checkbox"
              data-testid="proposal-consent"
              aria-label="确认已阅读提案内容"
              checked={confirmed}
              disabled={!canSubmitApproval}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            <span>
              我已核对
              {financial ? '金额及使用规则，同意尝试下单' : '正文与配图，同意公开发布'}
            </span>
          </label>
          <div className="c-actions c-actions-split">
            <button
              type="button"
              data-testid="proposal-approve"
              aria-label={financial ? '批准真实下单' : '批准公开发布'}
              disabled={!canSubmitApproval || !confirmed}
              onClick={() => onDecision('approve')}
            >
              {busy ? (
                <>
                  <Spinner size={13} />
                  <span>{financial ? '正在抢购…' : '正在发布…'}</span>
                </>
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
              暂不{financial ? '购买' : '发布'}
            </button>
          </div>
        </>
      ) : (
        <p className="meta" style={{ marginTop: 12 }}>
          {proposal.status === 'executed'
            ? '已完成本次操作，可在上方查看详细回执。'
            : proposal.status === 'rejected'
              ? financial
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
      {proposal.failureReason && (
        <p className="c-gap">{proposal.failureReason}</p>
      )}
    </section>
  );
}
