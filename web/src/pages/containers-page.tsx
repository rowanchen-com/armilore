import { useSearchParams } from 'react-router';
import { DockerWorkspace } from '@/components/containers/docker-workspace';

export function ContainersPage() {
  const [params] = useSearchParams();
  const project = params.get('compose') || '';
  const query = params.get('tab') === 'containers' ? (params.get('q') ?? '') : '';
  return (
    <DockerWorkspace
      key={JSON.stringify([project, query])}
      initialProject={project}
      initialContainer={query}
    />
  );
}
