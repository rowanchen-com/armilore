import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search } from 'lucide-react';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useTheme } from '@/contexts/ThemeContext';
import { useAuth } from '@/contexts/AuthContext';
import { getVisibleNavGroups } from '@/components/nav';

export function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const { t } = useTheme();
  const { session } = useAuth();
  const isAdmin = session?.user.role === 'admin';
  const navigate = useNavigate();
  const [query, setQuery] = useState('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return getVisibleNavGroups(isAdmin).flatMap((g) =>
      g.items.map((item) => ({
        ...item,
        groupLabel: t(g.labelKey),
        label: t(item.labelKey),
      }))
    ).filter(
      (i) =>
        !q ||
        i.label.toLowerCase().includes(q) ||
        i.path.toLowerCase().includes(q) ||
        i.groupLabel.toLowerCase().includes(q)
    );
  }, [query, t, isAdmin]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[520px] p-0 overflow-hidden">
        <div className="flex items-center gap-2 border-b border-[var(--ar-border)] px-3.5 py-2.5">
          <Search className="h-4 w-4 text-[var(--ar-text-muted)] shrink-0" />
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('common.search')}
            className="border-0 bg-transparent shadow-none focus:ring-0 px-1 h-8"
          />
        </div>
        <div className="max-h-[340px] overflow-y-auto p-1.5">
          {items.length === 0 ? (
            <div className="py-8 text-center text-[var(--ar-fs-sm)] text-[var(--ar-text-muted)]">
              {t('common.empty')}
            </div>
          ) : (
            items.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.path}
                  type="button"
                  onClick={() => {
                    navigate(item.path);
                    onOpenChange(false);
                    setQuery('');
                  }}
                  className="flex w-full items-center justify-between rounded-[6px] px-3 py-2 text-left text-[var(--ar-fs-sm)] text-[var(--ar-text)] hover:bg-[var(--ar-surface-hover)] cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Icon className="h-4 w-4 text-[var(--ar-text-secondary)]" />
                    <span>{item.label}</span>
                  </span>
                  <span className="text-[12px] text-[var(--ar-text-muted)]">{item.groupLabel}</span>
                </button>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
