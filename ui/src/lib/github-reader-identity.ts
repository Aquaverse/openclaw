import type { GatewayBrowserClient } from "../api/gateway.ts";

// A Personal reconnect can replace credentials without replacing the Gateway socket.
type Listener = (client: GatewayBrowserClient) => void;
const listeners = new Set<Listener>();

export function onGitHubReaderChange(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function invalidateGitHubReader(client: GatewayBrowserClient) {
  for (const listener of listeners) {
    listener(client);
  }
}
