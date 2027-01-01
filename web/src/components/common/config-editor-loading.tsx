import { Spinner } from '@/components/ui/spinner';

// Reserve the same viewport as ConfigEditor while the profile or JS chunk loads.
export function ConfigEditorLoading() {
  return (
    <div className="grid h-[42dvh] min-h-48 place-items-center rounded-md border bg-muted/20 text-muted-foreground">
      <Spinner className="size-5" />
    </div>
  );
}
