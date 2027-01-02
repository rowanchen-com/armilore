import { NativeInput } from '@/components/ui/native-input';
import { formatBytes } from '@/lib/format';

export function ArchivePicker({
  file,
  accept,
  label,
  onSelect,
}: {
  file?: File;
  accept?: string;
  label: string;
  onSelect: (file: File) => void;
}) {
  return (
    <label className="relative flex min-w-0 cursor-pointer items-center justify-between gap-3 rounded-md border border-dashed bg-muted/20 px-4 py-3 transition-colors hover:border-primary has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
      <NativeInput
        type="file"
        className="absolute inset-0 size-full cursor-pointer opacity-0"
        aria-label={label}
        accept={accept}
        onChange={(event) => {
          const selected = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (!selected) return;
          onSelect(selected);
        }}
      />
      <span className="min-w-0 break-all font-medium">{file?.name ?? label}</span>
      {file && (
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {formatBytes(file.size)}
        </span>
      )}
    </label>
  );
}
