import type { ActionProposal } from '@dianping/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ProposalCard } from '../consumer/cards';
import { AppShell } from '../shell/app-shell';
import { ThemeProvider } from '../shell/theme';
import { CommandPaletteProvider } from './command-palette';
import { UnifiedLoginForm } from './login-form';
import { ToastProvider } from './toast';

describe('Wave 9 UX primitives SSR & HITL invariants', () => {
  it('renders UnifiedLoginForm with noValidate, numeric code input, and clean copy', () => {
    const html = renderToStaticMarkup(
      <UnifiedLoginForm
        onSendCode={async () => {}}
        onLogin={async () => {}}
        layout="stack"
      />,
    );
    expect(html).toContain('noValidate=""');
    expect(html).toContain('data-testid="login-account"');
    expect(html).toContain('data-testid="login-code"');
    expect(html).toContain('inputMode="numeric"');
    expect(html).toContain('data-testid="send-code"');
    expect(html).toContain('data-testid="login-submit"');
    expect(html).not.toContain('本地联调可在服务端日志查看');
  });

  it('renders AppShell with accessibility skip link and command palette trigger', () => {
    const html = renderToStaticMarkup(
      <ThemeProvider>
        <ToastProvider>
          <CommandPaletteProvider>
            <AppShell active="consumer">
              <div>主工作区内容</div>
            </AppShell>
          </CommandPaletteProvider>
        </ToastProvider>
      </ThemeProvider>,
    );
    expect(html).toContain('class="od-skip-link"');
    expect(html).toContain('data-testid="open-command-palette"');
    expect(html).toContain('主工作区内容');
  });

  it('keeps ProposalCard strictly server-backed HITL with zero consent checkboxes or mock-loss toggles', () => {
    const completeProposal: ActionProposal = {
      proposalId: '00000000-0000-4000-8000-000000000010',
      runId: '00000000-0000-4000-8000-000000000011',
      sceneId: 'seckill.guarded_buy',
      toolName: 'seckill_guarded_buy',
      riskLevel: 'financial_write',
      status: 'pending',
      idempotencyKey: 'buy:101',
      version: 1,
      createdAt: '2026-11-25T10:00:00.000Z',
      updatedAt: '2026-11-25T10:00:00.000Z',
      arguments: {
        card: {
          voucherId: '101',
          shopId: '10',
          title: '午市双人套餐代金券',
          subTitle: '限时抢购',
          payValueYuan: '80.00',
          actualValueYuan: '100.00',
          rules: '周一至周日午市可用',
          refundPolicy: { status: 'unknown', source: 'not_returned' },
          stockAtProposal: 50,
          beginTime: '2026-11-25 11:00:00',
          endTime: '2026-12-25 23:59:59',
        },
      },
    };
    const html = renderToStaticMarkup(
      <ToastProvider>
        <ProposalCard
          proposal={completeProposal}
          busy={false}
          uncertain={false}
          onDecision={() => {}}
          onReconcile={() => {}}
        />
      </ToastProvider>,
    );
    expect(html).toContain('data-testid="proposal-approve"');
    expect(html).toContain('data-testid="proposal-reject"');
    expect(html).toContain('data-testid="proposal-refresh"');
    expect(html).not.toContain('proposal-consent');
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain('我已核对');
    expect(html).not.toContain('模拟网络丢响应');
  });
});
