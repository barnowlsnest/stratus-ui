import { GroupsView } from "@/components/groups-view";
import { RequireConnection } from "@/components/require-connection";

export const metadata = { title: "Groups · Stratus" };

export default function GroupsPage() {
  return (
    <RequireConnection>
      <GroupsView />
    </RequireConnection>
  );
}
