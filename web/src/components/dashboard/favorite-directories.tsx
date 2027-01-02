import { FolderOpen } from '@phosphor-icons/react';
import { Link } from 'react-router';
import { useRequestReview } from '@/hooks/use-request-review';
import { useI18n } from '@/hooks/use-i18n';

export function FavoriteDirectories() {
  const { t } = useI18n();
  const { review, error } = useRequestReview<{ id: number; label: string; path: string }[]>(
    '/files/favorites',
    true,
  );
  if (error) return <p role="alert">{t('fs.favoriteFailed')}</p>;
  if (!review?.length)
    return (
      <Link to="/files" className="m-auto text-sm text-muted-foreground hover:text-foreground">
        {t(review ? 'fs.defaultDirectory' : 'common.loading')}
      </Link>
    );
  return (
    <ul className="max-h-60 divide-y overflow-y-auto">
      {review.map((item) => (
        <li key={item.id}>
          <Link
            to={'/files?path=' + encodeURIComponent(item.path)}
            title={item.path}
            className="flex items-center gap-2 rounded-md p-2 text-sm hover:bg-muted"
          >
            <FolderOpen className="size-4 shrink-0" />
            <span className="truncate">{item.label || item.path}</span>
            {item.label && (
              <span className="ml-auto truncate font-mono text-xs text-muted-foreground">
                {item.path}
              </span>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );
}
