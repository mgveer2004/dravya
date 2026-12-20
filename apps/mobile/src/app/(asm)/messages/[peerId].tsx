import { useLocalSearchParams } from "expo-router";
import { ChatScreen } from "../../../features/messages/chat-screen";

function oneParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

export default function AsmChatRoute() {
  const params = useLocalSearchParams<{ peerId?: string | string[] }>();
  return <ChatScreen peerId={oneParam(params.peerId)} role="ASM" backFallback="/(asm)/(tabs)/messages" />;
}
