// Telegram bridge: the autopilot reaches the user only when it needs a person. Long polling from this PC (no public
// address, no webhook). Questions go out with numbered buttons; a tap, or a reply with the number, answers the
// newest open question. Only the chat that linked itself with the one-time code is listened to.

import { randomBytes } from 'node:crypto';
import { isStatusRequest } from './autopilot.ts';

export interface TelegramSettings { token: string; chatId?: number; linkCode?: string }
export interface TelegramStatus { configured: boolean; linked: boolean; linkCode: string | null; error: string | null; bot: string | null }
type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

interface Update {
  update_id: number;
  message?: { chat: { id: number }; text?: string; from?: { first_name?: string } };
  callback_query?: { id: string; data?: string; message?: { chat: { id: number } } };
}

export const newLinkCode = (): string => randomBytes(3).toString('hex').toUpperCase();

/** "q:<id>:<n>" from a button, or a bare number typed in the chat. */
export function parseAnswer(input: { data?: string; text?: string }): { question: string | null; choice: number } | null {
  const button = input.data ? /^q:([\w-]+):(\d)$/.exec(input.data) : null;
  if (button) return { question: button[1]!, choice: Number(button[2]) };
  const typed = input.text ? /^\s*([1-9])\s*(번)?\s*$/.exec(input.text) : null;
  return typed ? { question: null, choice: Number(typed[1]) } : null;
}

export class TelegramBridge {
  readonly #load: () => TelegramSettings | null;
  readonly #save: (settings: TelegramSettings | null) => void;
  readonly #onAnswer: (question: string | null, choice: number) => string;
  readonly #onStatus: () => string;
  readonly #onText: (text: string) => string | null;
  readonly #fetch: FetchLike;
  #offset = 0;
  #polling = false;
  #stop: AbortController | null = null;
  #error: string | null = null;
  #bot: string | null = null;

  constructor(options: { load: () => TelegramSettings | null; save: (settings: TelegramSettings | null) => void; onAnswer: (question: string | null, choice: number) => string; onStatus?: () => string; onText?: (text: string) => string | null; fetch?: FetchLike }) {
    this.#load = options.load;
    this.#save = options.save;
    this.#onAnswer = options.onAnswer;
    this.#onStatus = options.onStatus ?? (() => 'Agent Desk');
    this.#onText = options.onText ?? (() => null);
    this.#fetch = options.fetch ?? (fetch as unknown as FetchLike);
  }

  status(): TelegramStatus {
    const settings = this.#load();
    return { configured: !!settings?.token, linked: !!settings?.chatId, linkCode: settings && !settings.chatId ? settings.linkCode ?? null : null, error: this.#error, bot: this.#bot };
  }

  async #call(method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown> | null> {
    const settings = this.#load();
    if (!settings?.token) return null;
    const reply = await this.#fetch(`https://api.telegram.org/bot${settings.token}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
    const parsed = (await reply.json()) as { ok?: boolean; result?: unknown; description?: string };
    if (!parsed.ok) throw new Error(parsed.description ?? `${method} failed`);
    return { result: parsed.result };
  }

  /** Saves a token, checks it, and returns the code the user sends to the bot to link this chat. */
  async configure(token: string): Promise<TelegramStatus> {
    const clean = token.trim();
    if (!/^\d+:[\w-]{20,}$/.test(clean)) throw new Error('This does not look like a bot token (123456:ABC...).');
    this.#save({ token: clean, linkCode: newLinkCode() });
    try {
      const me = await this.#call('getMe', {});
      this.#bot = ((me?.result as { username?: string } | undefined)?.username) ?? null;
      this.#error = null;
    } catch (error) { this.#error = error instanceof Error ? error.message : String(error); this.#save(null); throw error; }
    this.start();
    return this.status();
  }

  remove(): void { this.stop(); this.#save(null); this.#bot = null; this.#error = null; }

  /** Sends a message to the linked chat; buttons are numbered answers to one question. Never throws. */
  async send(text: string, question?: { id: string; count: number }, quiet = false): Promise<boolean> {
    const settings = this.#load();
    if (!settings?.token || !settings.chatId) return false;
    try {
      await this.#call('sendMessage', {
        chat_id: settings.chatId, text: text.slice(0, 3900), disable_web_page_preview: true, ...(quiet ? { disable_notification: true } : {}),
        ...(question ? { reply_markup: { inline_keyboard: [Array.from({ length: question.count }, (_, index) => ({ text: String(index + 1), callback_data: `q:${question.id}:${index + 1}` }))] } } : {}),
      });
      this.#error = null;
      return true;
    } catch (error) { this.#error = error instanceof Error ? error.message : String(error); return false; }
  }

  start(): void {
    if (this.#polling || !this.#load()?.token) return;
    this.#polling = true;
    void this.#loop();
  }

  stop(): void { this.#polling = false; this.#stop?.abort(); this.#stop = null; }

  /** One getUpdates round; exported for tests through poll(). */
  async poll(timeoutSeconds = 25): Promise<void> {
    this.#stop = new AbortController();
    const got = await this.#call('getUpdates', { offset: this.#offset, timeout: timeoutSeconds, allowed_updates: ['message', 'callback_query'] }, this.#stop.signal);
    for (const update of ((got?.result as Update[] | undefined) ?? [])) {
      this.#offset = update.update_id + 1;
      await this.#handle(update);
    }
  }

  async #handle(update: Update): Promise<void> {
    const settings = this.#load();
    if (!settings) return;
    const chat = update.message?.chat.id ?? update.callback_query?.message?.chat.id;
    if (chat === undefined) return;
    if (!settings.chatId) {
      // link: the chat that sends the one-time code (as text or "/start CODE") becomes the user's chat
      const text = update.message?.text ?? '';
      if (settings.linkCode && text.toUpperCase().includes(settings.linkCode)) {
        this.#save({ token: settings.token, chatId: chat });
        await this.send('Agent Desk와 연결되었습니다. 자동 진행 중 사람이 필요할 때만 여기로 묻겠습니다.');
      }
      return;
    }
    if (chat !== settings.chatId) return;
    if (update.message?.text && isStatusRequest(update.message.text)) { await this.send(this.#onStatus()); return; }
    const answer = parseAnswer({ ...(update.callback_query?.data ? { data: update.callback_query.data } : {}), ...(update.message?.text ? { text: update.message.text } : {}) });
    if (update.callback_query) await this.#call('answerCallbackQuery', { callback_query_id: update.callback_query.id }).catch(() => null);
    if (!answer) {
      // free text: an answer with conditions to a run's open question, if one is waiting
      const reply = update.message?.text ? this.#onText(update.message.text) : null;
      if (reply !== null) { if (reply) await this.send(reply); return; }
      if (update.message?.text) await this.send('질문에는 번호(1, 2, 3...)로 답해 주세요. 진행 상황은 "상태", 새 요청은 그냥 글로 보내면 됩니다.');
      return;
    }
    await this.send(this.#onAnswer(answer.question, answer.choice));
  }

  async #loop(): Promise<void> {
    while (this.#polling) {
      try { await this.poll(); this.#error = null; await new Promise(resolve => setTimeout(resolve, 250)); }
      catch (error) {
        if (!this.#polling) break;
        this.#error = error instanceof Error ? error.message : String(error);
        await new Promise(resolve => setTimeout(resolve, 15_000));
      }
    }
  }
}
