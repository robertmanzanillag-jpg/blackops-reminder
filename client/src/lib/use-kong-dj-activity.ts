import { useQuery } from "@tanstack/react-query";
import { djActivityStatus, type DjActivity } from "@shared/kong-dj-activity";
import { useWorkspaceRole } from "./workspace-role";

export function useKongDjActivity(enabled = true) {
  const workspace = useWorkspaceRole();
  const query = useQuery<DjActivity>({
    queryKey: ["/api/agents-office/kong-invitations/activity"],
    enabled: enabled && workspace.isOwner, staleTime: 25_000, refetchInterval: 60_000, retry: false,
  });
  return djActivityStatus(query.isError ? null : query.data, Date.now());
}
