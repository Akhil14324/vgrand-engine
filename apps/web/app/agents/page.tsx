import { redirect } from "next/navigation";

/** The Agent Team now lives inside the Marketing Agents module. Old links land on its Agents tab. */
export default function AgentsPage() {
  redirect("/marketing-agents");
}
