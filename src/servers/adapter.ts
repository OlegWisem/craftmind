import type { Bot } from "mineflayer";
export interface ServerAdapter {
  id: string;
  claimBlock?: string;
  claimFeedback?: (message: string, username: string) => boolean;
  homeCommand?: string;
  retreatCommand?: string;
  bedMenu?: boolean;
  prepare?: (bot: Bot) => void;
  authenticate?: (bot: Bot, register: boolean) => Promise<void>;
  randomTravel?: (bot: Bot) => Promise<void>;
  graveTeleport?: (bot: Bot, target: [number, number, number], active?: () => boolean) => Promise<void>;
}
export const vanilla: ServerAdapter = { id: "vanilla" };
