import type { Answer, ErrorCode, Fields, Reply, RequestName } from '../protocol.ts';

/** What the service worker answers when it cannot do something. The message can be shown as it is. */
export class RequestError extends Error {
  override readonly name = 'RequestError';
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Asks the service worker for something. Only it receives this, because no page listens for messages. */
export async function send<N extends RequestName>(name: N, fields: Fields<N>): Promise<Answer<N>> {
  const reply: Reply | undefined = await chrome.runtime.sendMessage({ name, fields });
  if (!reply) throw new RequestError('unexpected', 'Kiwi did not answer. Please try again.');
  if (!reply.ok) throw new RequestError(reply.code, reply.message);
  return reply.answer as Answer<N>;
}
