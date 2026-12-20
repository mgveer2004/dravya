import { MessagesListScreen } from "../../../features/messages/messages-list-screen";

/** Messages tab: direct chat with the MRs on the ASM's team. System alerts live behind the Home bell (`/(asm)/notifications`). */
export default function AsmMessages() {
  return <MessagesListScreen role="ASM" threadBasePath="/(asm)/messages" />;
}
