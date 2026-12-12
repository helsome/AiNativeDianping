'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { uuidSchema } from '@dianping/contracts';
import { z } from 'zod';
import { api, ApiError, postJson, sessionSchema } from '../../lib/api';
import { humanizeErrorMessage } from '../../lib/labels';
import { clearRecentRuns } from '../../lib/recent-runs';
import { AppShell } from '../shell/app-shell';
import { UnifiedLoginForm } from '../ui/login-form';
import { Skeleton, Spinner } from '../ui/motion';
import { useToast } from '../ui/toast';

export function Workspace({
  active,
  title,
  description,
  children,
}: {
  active: 'merchant' | 'xray';
  title: string;
  description: string;
  children: ReactNode;
}) {
  const client = useQueryClient();
  const { pushToast } = useToast();
  const [pendingRunId, setPendingRunId] = useState<string | null>(null);

  useEffect(() => {
    if (active !== 'xray' || typeof window === 'undefined') {
      setPendingRunId(null);
      return;
    }
    const parsed = uuidSchema.safeParse(
      new URLSearchParams(window.location.search).get('runId'),
    );
    setPendingRunId(parsed.success ? parsed.data : null);
  }, [active]);

  const session = useQuery({
    queryKey: ['session'],
    queryFn: () => api('auth/session', sessionSchema),
    staleTime: 0,
  });
  const logout = useMutation({
    mutationFn: () =>
      api('auth/logout', z.object({ success: z.literal(true) }), postJson({})),
    onSuccess: async () => {
      clearRecentRuns();
      await client.cancelQueries();
      client.removeQueries({
        predicate: (query) => query.queryKey[0] !== 'session',
      });
      await client.resetQueries({ queryKey: ['session'] });
      pushToast('已安全退出登录', 'info');
    },
  });

  const user = session.data?.user;
  const userSlot = user ? (
    <div className="od-user-row">
      <span className="od-user-avatar" aria-hidden="true">
        {user.nickName.slice(0, 1).toUpperCase()}
      </span>
      <div className="od-user-info">
        <span className="od-user-name">{user.nickName}</span>
        <span className="od-user-id">#{user.id}</span>
      </div>
      <button
        type="button"
        className="ghost"
        data-testid="logout"
        aria-label="退出登录"
        onClick={() => logout.mutate()}
        disabled={logout.isPending}
      >
        {logout.isPending ? <Spinner size={12} /> : '退出'}
      </button>
    </div>
  ) : null;

  const nonAuthSessionError =
    session.error &&
    !(session.error instanceof ApiError && session.error.status === 401);

  const loginTitle = active === 'merchant' ? '登录商家工作台' : '登录运行透视';
  const loginSubtitle =
    active === 'merchant'
      ? '登录后可管理你名下门店的经营诊断、差评回复审批与活动复盘。'
      : pendingRunId
        ? `登录后将自动为你打开运行记录 ${pendingRunId.slice(0, 8)}…，查看路由依据与完整工具事件。`
        : '登录后可查看你发起的 AI 运行时间轴、双路径对比与降级监测。';

  return (
    <AppShell active={active} userSlot={userSlot}>
      <div className="od-scroll-page">
        <main className="od-page">
          <header className="od-page-header">
            <h1>{title}</h1>
            <p>{description}</p>
          </header>
          {logout.error && (
            <p role="alert" className="error">
              {humanizeErrorMessage(logout.error.message)}
            </p>
          )}
          {session.isPending ? (
            <section className="od-section" aria-label="正在验证登录状态">
              <Skeleton style={{ height: 24, width: '36%' }} />
              <Skeleton style={{ height: 120, width: '100%', marginTop: 16 }} />
            </section>
          ) : user ? (
            <div key={user.id} className="od-fade-in">
              {children}
            </div>
          ) : (
            <section className="od-surface" aria-labelledby="login-title">
              <h2 id="login-title">{loginTitle}</h2>
              <p className="muted" style={{ marginBottom: 16 }}>
                {loginSubtitle}
              </p>
              {nonAuthSessionError && (
                <div className="od-inline-alert is-error" role="alert" style={{ marginBottom: 14 }}>
                  <span>{humanizeErrorMessage(session.error.message)}</span>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => void session.refetch()}
                  >
                    重试检查登录状态
                  </button>
                </div>
              )}
              <UnifiedLoginForm
                autoFocus
                layout="inline"
                submitLabel="登录"
                onSendCode={async (phone) => {
                  await api(
                    'auth/code',
                    z.object({ success: z.literal(true) }),
                    postJson({ phone }),
                  );
                }}
                onLogin={async (phone, code) => {
                  const data = await api(
                    'auth/login',
                    sessionSchema,
                    postJson({ phone, code }),
                  );
                  await client.cancelQueries();
                  client.removeQueries({
                    predicate: (query) => query.queryKey[0] !== 'session',
                  });
                  client.setQueryData(['session'], data);
                  pushToast('登录成功，欢迎回来', 'success');
                }}
              />
            </section>
          )}
        </main>
      </div>
    </AppShell>
  );
}
