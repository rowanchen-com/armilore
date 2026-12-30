import { DockerSetup } from '@/components/containers/docker-setup';
import { DockerTaskStatus } from '@/components/containers/docker-task-status';
import { useDockerTask } from '@/components/containers/use-docker-task';
import type { DockerRequirements } from '@/lib/docker/api';

export default function ContainerRequirements({
  requirements,
  needsCompose,
  retry,
  checking,
}: {
  requirements: DockerRequirements;
  needsCompose: boolean;
  retry: () => void;
  checking: boolean;
}) {
  const { task, setTask, submit, pending } = useDockerTask(retry);
  return (
    <div className="mb-4 rounded-lg border bg-muted/30">
      {task && (
        <DockerTaskStatus key={task.id} task={task} rows={[]} dismiss={() => setTask(undefined)} />
      )}
      <DockerSetup
        compact
        needsCompose={needsCompose}
        requirements={requirements}
        pending={checking || pending}
        retry={retry}
        submit={submit}
      />
    </div>
  );
}
