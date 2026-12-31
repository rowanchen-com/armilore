import { useSearchParams } from 'react-router';
import { TerminalWorkspace } from '@/components/terminal/terminal-workspace';

export function TerminalPage() {
  const [params] = useSearchParams();
  const cwd = params.get('cwd') || undefined;
  return <TerminalWorkspace key={cwd ?? ''} initialCwd={cwd} />;
}
