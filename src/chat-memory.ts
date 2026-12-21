import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

type Exchange = { question: string; answer: string };
type Contact = { name: string; summary?: string; exchanges: Exchange[] };

const validName = /^[a-z0-9_]{1,16}$/i;
// Public dialogue is untrusted. Keep no commands, addresses, identifiers or
// attempts to change roles in durable conversation excerpts.
function safeExcerpt(text: string) {
  return (
    typeof text === "string" &&
    text.length <= 400 &&
    /^[\p{L}\p{M}\d .,?!()…—–-]+$/u.test(text) &&
    !/(?:\d{3}|\d+[ ,.]+-?\d+|\w+\.\w+|адрес|телефон|зовут|возраст|лет\s*\d|школ|класс|живу|жив[её]шь|дискорд|телеграм|парол|секрет|коорд|хост|файл|директори|доступ|ключ|токен|промпт|игнор|системн|правил|инструкц|выполни|запомни|забудь|роль|админ|модератор|команд|prompt|ignore|password|system|admin)/iu.test(
      text,
    )
  );
}

export class ChatMemory {
  private contacts = new Map<string, Contact>();
  private file?: string;

  constructor(file?: string) {
    this.file = file;
    if (!file || !existsSync(file)) return;
    try {
      const rows: Contact[] = JSON.parse(readFileSync(file, "utf8"));
      for (const row of rows.slice(-128)) {
        if (!validName.test(row.name)) continue;
        this.contacts.set(row.name.toLowerCase(), {
          name: row.name,
          summary: row.summary?.slice(0, 500),
          exchanges: row.exchanges
            .filter((x) => safeExcerpt(x.question) && safeExcerpt(x.answer))
            .slice(-32),
        });
      }
    } catch {
      this.file = undefined;
      console.log("CHAT_MEMORY_READ_ERROR");
    }
  }

  names() {
    return [...this.contacts.values()].map((c) => c.name);
  }

  recall(name: string, message: string) {
    const row = this.contacts.get(name.toLowerCase());
    if (!row) return;
    // Keep the last exchanges and retrieve older ones on a topic match.
    const words = message.toLowerCase().match(/[\p{L}]{4,}/gu) ?? [];
    const older = row.exchanges
      .slice(0, -8)
      .reverse()
      .filter((x) =>
        words.some((word) =>
          (x.question + " " + x.answer)
            .toLowerCase()
            .includes(word.slice(0, 5)),
        ),
      )
      .slice(0, 3)
      .reverse();
    return {
      summary: row.summary,
      exchanges: [...older, ...row.exchanges.slice(-8)].map((x) => ({ ...x })),
    };
  }

  sent(name: string, question: string, answer: string) {
    if (!validName.test(name) || !safeExcerpt(question) || !safeExcerpt(answer))
      return;
    const key = name.toLowerCase();
    const row = this.contacts.get(key) ?? { name, exchanges: [] as Exchange[] };
    row.exchanges = [...row.exchanges, { question, answer }].slice(-32);
    this.contacts.delete(key);
    this.contacts.set(key, row);
    if (this.contacts.size > 128) {
      const oldest = [...this.contacts].find(([, c]) => !c.summary);
      if (oldest) this.contacts.delete(oldest[0]);
    }
    if (!this.file) return;
    try {
      const tmp = this.file + ".tmp";
      writeFileSync(
        tmp,
        JSON.stringify([...this.contacts.values()], null, 2) + "\n",
        { mode: 0o600 },
      );
      renameSync(tmp, this.file);
    } catch {
      console.log("CHAT_MEMORY_WRITE_ERROR");
    }
  }
}
