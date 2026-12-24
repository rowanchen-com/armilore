import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Eye, EyeOff, KeyRound, Lock, Moon, Sun, User } from 'lucide-react';
import armiloreLogo from '@/assets/armilore.svg';
import { api, ApiRequestError } from '@/lib/api';
import { useAuth } from '@/contexts/AuthContext';
import { useTheme } from '@/contexts/ThemeContext';
import { LanguageMenu } from '@/components/LanguageMenu';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export function LoginPage() {
  const { dark, toggleDark, t } = useTheme();
  const { refreshSession } = useAuth();
  const navigate = useNavigate();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await api.post<{ mfa_required?: boolean }>('/auth/login', {
        username: username.trim(),
        password,
        code: mfaRequired ? mfaCode.trim() : '',
      });
      if (res?.mfa_required) {
        setMfaRequired(true);
        setSubmitting(false);
        return;
      }
      await refreshSession();
      navigate('/', { replace: true });
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setError(err.message || t('login.error'));
      } else {
        setError(t('login.error'));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="ar-login-backdrop flex min-h-screen w-full flex-col justify-between p-4 sm:p-6">
      {/* Top-Right Controls — exact same unified scale as MainLayout */}
      <div className="flex items-center justify-end gap-2">
        <LanguageMenu />
        <Button variant="outline" size="icon" onClick={toggleDark} aria-label="Toggle theme">
          {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </Button>
      </div>

      {/* Centered Login Card */}
      <div className="mx-auto my-auto w-full max-w-[var(--ar-login-w)] py-8">
        <div className="ar-card p-6 sm:p-8 shadow-sm">
          <div className="mb-6 flex flex-col items-center text-center">
            <img src={armiloreLogo} alt="Armilore" className="h-11 w-11 mb-3" />
            <h1 className="text-[22px] font-semibold tracking-tight text-[var(--ar-text)]">
              Armilore
            </h1>
            <p className="mt-1 text-[var(--ar-fs-sm)] text-[var(--ar-text-muted)]">
              {t('brand.subtitle')}
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label className="block text-[var(--ar-fs-sm)] font-medium text-[var(--ar-text)]">
                {t('login.username')}
              </label>
              <div className="relative">
                <User className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ar-text-muted)]" />
                <Input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={t('login.usernamePlaceholder')}
                  autoComplete="username"
                  required
                  className="pl-9"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-[var(--ar-fs-sm)] font-medium text-[var(--ar-text)]">
                {t('login.password')}
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ar-text-muted)]" />
                <Input
                  type={showPwd ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t('login.passwordPlaceholder')}
                  autoComplete="current-password"
                  required
                  className="pl-9 pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPwd((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--ar-text-muted)] hover:text-[var(--ar-text)] cursor-pointer"
                  aria-label="Toggle password visibility"
                >
                  {showPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {mfaRequired && (
              <div className="space-y-1.5">
                <label className="block text-[var(--ar-fs-sm)] font-medium text-[var(--ar-text)]">
                  {t('login.mfaCode')}
                </label>
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ar-text-muted)]" />
                  <Input
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value)}
                    placeholder={t('login.mfaPlaceholder')}
                    inputMode="numeric"
                    maxLength={6}
                    required
                    className="pl-9 font-mono-num"
                  />
                </div>
              </div>
            )}

            {error && (
              <div className="rounded-[var(--ar-radius-sm)] border border-[var(--ar-danger)]/30 bg-[var(--ar-danger-soft)] px-3 py-2 text-[var(--ar-fs-sm)] text-[var(--ar-danger)]">
                {error}
              </div>
            )}

            <Button type="submit" disabled={submitting} className="w-full h-[42px] text-[15px]">
              {submitting ? t('login.signingIn') : t('login.submit')}
            </Button>
          </form>
        </div>
      </div>

      {/* Bottom Version Stamp */}
      <div className="text-center font-mono-num text-[12px] text-[var(--ar-text-muted)]">
        Armilore · v0.0.1
      </div>
    </div>
  );
}
