'use client';

import { useEffect, useRef, useState } from 'react';
import { humanizeErrorMessage } from '../../lib/labels';
import { Spinner } from './motion';

export function UnifiedLoginForm({
  onSendCode,
  onLogin,
  layout = 'stack',
  autoFocus = false,
  submitLabel = '登录',
}: {
  onSendCode: (phone: string) => Promise<void>;
  onLogin: (phone: string, code: string) => Promise<void>;
  layout?: 'stack' | 'inline';
  autoFocus?: boolean;
  submitLabel?: string;
}) {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [sending, setSending] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [shakeKey, setShakeKey] = useState(0);
  const phoneInputRef = useRef<HTMLInputElement | null>(null);
  const codeInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  const trimmedPhone = phone.trim();
  const trimmedCode = code.trim();
  const busy = sending || submitting;

  function handlePhoneChange(nextPhone: string) {
    setPhone(nextPhone);
    if (nextPhone !== phone) {
      setNotice('');
      setError('');
      if (cooldown > 0) setCooldown(0);
    }
  }

  async function handleSendCode() {
    if (!trimmedPhone || sending || cooldown > 0) {
      if (!trimmedPhone) {
        setError('请输入手机号或邮箱');
        setShakeKey((k) => k + 1);
        phoneInputRef.current?.focus();
      }
      return;
    }
    setSending(true);
    setError('');
    setNotice('');
    try {
      await onSendCode(trimmedPhone);
      setCooldown(60);
      setNotice('验证码已发送，请查收短信或邮件。');
      codeInputRef.current?.focus();
    } catch (failure) {
      setError(
        humanizeErrorMessage(
          failure instanceof Error ? failure.message : '验证码发送失败',
        ),
      );
      setShakeKey((k) => k + 1);
    } finally {
      setSending(false);
    }
  }

  async function submitLogin(codeValue: string) {
    if (!trimmedPhone || !codeValue || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      await onLogin(trimmedPhone, codeValue);
      setCode('');
    } catch (failure) {
      setError(
        humanizeErrorMessage(
          failure instanceof Error ? failure.message : '登录失败',
        ),
      );
      setShakeKey((k) => k + 1);
      codeInputRef.current?.focus();
      codeInputRef.current?.select();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!trimmedPhone) {
      setError('请输入手机号或邮箱');
      setShakeKey((k) => k + 1);
      phoneInputRef.current?.focus();
      return;
    }
    if (!trimmedCode) {
      if (cooldown === 0) {
        await handleSendCode();
      } else {
        codeInputRef.current?.focus();
      }
      return;
    }
    await submitLogin(trimmedCode);
  }

  return (
    <div className="od-login-form-wrap">
      <form
        noValidate
        onSubmit={(e) => void handleSubmit(e)}
        className={layout === 'inline' ? 'row' : 'od-login-stack'}
      >
        <label className={layout === 'inline' ? 'grow' : undefined}>
          手机号或邮箱
          <input
            ref={phoneInputRef}
            autoFocus={autoFocus}
            aria-label="手机或邮箱"
            data-testid="login-account"
            value={phone}
            onChange={(e) => handlePhoneChange(e.target.value)}
            autoComplete="username"
            placeholder="输入手机号或邮箱"
            required
            maxLength={64}
          />
        </label>
        {layout === 'inline' && (
          <button
            type="button"
            className="secondary"
            aria-label="发送验证码"
            data-testid="send-code"
            disabled={busy || !trimmedPhone || cooldown > 0}
            onClick={() => void handleSendCode()}
          >
            {sending ? (
              <>
                <Spinner size={13} />
                <span>发送中…</span>
              </>
            ) : cooldown > 0 ? (
              <span className="tabular">{cooldown}s 后重发</span>
            ) : (
              '发送验证码'
            )}
          </button>
        )}
        <label>
          验证码
          <input
            ref={codeInputRef}
            aria-label="验证码"
            data-testid="login-code"
            inputMode="numeric"
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              if (error) setError('');
            }}
            autoComplete="one-time-code"
            placeholder="输入收到的验证码"
            maxLength={12}
            required
          />
        </label>
        {layout === 'stack' ? (
          <div className="c-actions">
            <button
              type="button"
              className="secondary"
              aria-label="发送验证码"
              data-testid="send-code"
              disabled={busy || !trimmedPhone || cooldown > 0}
              onClick={() => void handleSendCode()}
            >
              {sending ? (
                <>
                  <Spinner size={13} />
                  <span>发送中…</span>
                </>
              ) : cooldown > 0 ? (
                <span className="tabular">{cooldown}s 后重发</span>
              ) : (
                '发送验证码'
              )}
            </button>
            <button
              aria-label="确认登录"
              data-testid="login-submit"
              disabled={busy || !trimmedPhone || !trimmedCode}
            >
              {submitting ? (
                <>
                  <Spinner size={13} />
                  <span>正在登录…</span>
                </>
              ) : (
                submitLabel
              )}
            </button>
          </div>
        ) : (
          <button
            aria-label="确认登录"
            data-testid="login-submit"
            disabled={busy || !trimmedPhone || !trimmedCode}
          >
            {submitting ? (
              <>
                <Spinner size={13} />
                <span>正在登录…</span>
              </>
            ) : (
              submitLabel
            )}
          </button>
        )}
      </form>
      {notice && (
        <p role="status" className="od-login-feedback muted od-fade-in">
          {notice}
        </p>
      )}
      {error && (
        <p
          key={shakeKey}
          role="alert"
          className="od-login-feedback error od-error-shake"
        >
          {error}
        </p>
      )}
    </div>
  );
}
