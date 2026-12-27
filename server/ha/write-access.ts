import type { HaTargetResult } from "../config.ts";
import type { HaClient, RestClient } from "../context.ts";

export const HA_READ_ONLY = "The local Taxis preview has read-only access to Home Assistant.";

export function homeAssistantWritesAllowed(target: HaTargetResult, mockWrites: string | undefined): boolean {
  if (!target.ok) return false;
  const { mode, wsUrl, restUrl, token } = target.target;
  if (mode === "app") return wsUrl === "ws://supervisor/core/websocket" && restUrl === "http://supervisor/core/api";
  if (mockWrites !== "1" || token !== "mock") return false;
  const match = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):([0-9]{1,5})\/api$/.exec(restUrl);
  return Boolean(match && wsUrl === `ws://${match[1]}:${match[2]}/api/websocket`);
}

export function readOnlyHa(client: HaClient): HaClient {
  return {
    command: client.command.bind(client),
    write: async () => {
      throw new Error(HA_READ_ONLY);
    },
    act: async () => {
      throw new Error(HA_READ_ONLY);
    },
  };
}

export function readOnlyRest(client: RestClient): RestClient {
  return {
    get: client.get.bind(client),
    request: async (method, path, body, signal) => {
      if (method !== "GET") throw new Error(HA_READ_ONLY);
      return signal ? client.request(method, path, body, signal) : client.request(method, path, body);
    },
    post: async () => {
      throw new Error(HA_READ_ONLY);
    },
  };
}
