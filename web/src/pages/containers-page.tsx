import { useSearchParams } from 'react-router';
import { DockerWorkspace } from '@/components/containers/docker-workspace';

export function ContainersPage() {
  const [params] = useSearchParams();
  const project = params.get('compose') || '';
  return <DockerWorkspace key={project} initialProject={project} />;
}
