import { publicMessage, recipient } from "./courtesy.ts";

// Some servers relay player chat to the client as system messages, formatted
// like "[Server] Name: text". Text that a player typed must never be taken for
// a server notice (an edit denial, a claim or bed confirmation).
export function serverNotice(message: string, origin: string) {
  return origin !== "chat" && !publicMessage(message);
}

// True when a public message names this player as its addressee. Requests
// that change the bot's behaviour must come from a conversation with it, not
// from players talking to each other.
export function addressedTo(text: string, username: string) {
  const who = recipient(text, [username]);
  return !!who && who.toLowerCase() === username.toLowerCase();
}
