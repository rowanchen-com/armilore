import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { useRequestReview } from '@/hooks/use-request-review';

// Store guides use plain Markdown. Render only their inline code and emphasis as React text.
function inline(text: string) {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((part, index) => {
    if (index % 2 === 0) return part;
    if (part.startsWith('**')) {
      return (
        <strong key={index} className="font-semibold text-foreground">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return (
      <code key={index} className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">
        {part.slice(1, -1)}
      </code>
    );
  });
}

export function AppReadme({ id }: { id: string }) {
  const { locale, t } = useI18n();
  const {
    review: guide,
    loading,
    error,
    refresh,
  } = useRequestReview<string>(
    `/apps/${encodeURIComponent(id)}/guide?${new URLSearchParams({ locale })}`,
    true,
    { timeout: 30000 },
  );

  if (loading) {
    return (
      <div
        role="status"
        aria-label={t('common.loading')}
        className="flex justify-center py-8 text-muted-foreground"
      >
        <Spinner />
      </div>
    );
  }
  if (error) {
    return (
      <div className="flex flex-wrap items-center gap-3" role="alert">
        <span className="text-sm text-destructive wrap-anywhere">{error}</span>
        <Button type="button" size="sm" variant="outline" onClick={refresh}>
          {t('common.refresh')}
        </Button>
      </div>
    );
  }
  if (!guide) return <p className="text-sm text-muted-foreground">{t('apps.noReadme')}</p>;
  return (
    <div className="space-y-2 rounded-[10px] border bg-card p-4 text-sm leading-relaxed wrap-anywhere text-subtle-foreground">
      {guide.split(/\r?\n/).map((line, index) => {
        if (line.startsWith('# '))
          return (
            <h3 key={index} className="text-base font-semibold text-foreground">
              {inline(line.slice(2))}
            </h3>
          );
        if (line.startsWith('## '))
          return (
            <h4 key={index} className="pt-2 font-semibold text-foreground">
              {inline(line.slice(3))}
            </h4>
          );
        if (line.startsWith('- ')) {
          return (
            <ul key={index} className="list-disc ps-5">
              <li>{inline(line.slice(2))}</li>
            </ul>
          );
        }
        return line.trim() ? (
          <p key={index} className="whitespace-pre-wrap">
            {inline(line)}
          </p>
        ) : null;
      })}
    </div>
  );
}
