/** A message as somebody has published it. */
export interface Published {
  readonly topic: string;
  readonly message: string;
  readonly tag: number;
  readonly ttl: number;
  readonly attestation?: string | undefined;
}

/** Everything that the relay knows about one name. */
interface Mailbox {
  /** The topics that it listens to, also while it is away. */
  readonly topics: Set<string>;
  /** What it has not confirmed yet, by the ID under which it was sent. */
  readonly unconfirmed: Map<number, Published>;
  /** How to reach it. Absent while it is away. */
  send?: (text: string) => void;
}

/**
 * WalletConnect's relay in memory. It behaves like the real one, which was tried out on 31 December 2026: it keeps
 * messages for a name that is away, sends them again until they are confirmed, and hands what nobody has listened to so
 * far to whoever comes first.
 */
export class FakeRelay {
  readonly published: Published[] = [];
  /** The addresses with which somebody has connected. */
  readonly visits: URL[] = [];
  /** Refuses everybody, like the real one does with an unknown project ID. */
  isClosed = false;
  /** How often somebody has said something here. */
  talk = 0;
  /** Takes everything and answers nothing. */
  isSilent = false;
  /** What WalletConnect's own server says about a message. */
  attest: (message: Published) => string | undefined = () => undefined;
  readonly #mailboxes = new Map<string, Mailbox>();
  /** What has come for topics that nobody listens to yet. */
  readonly #waiting: Published[] = [];
  #lastId = 1000;

  /** Somebody connects. Returns what to do with their messages, or nothing if they are not let in. */
  connect(address: string, send: (text: string) => void) {
    const url = new URL(address);
    this.visits.push(url);
    if (this.isClosed) return undefined;
    const name = nameIn(url.searchParams.get('auth') ?? '');
    const fresh: Mailbox = { topics: new Set(), unconfirmed: new Map() };
    const mailbox = this.#mailboxes.get(name) ?? fresh;
    this.#mailboxes.set(name, mailbox);
    mailbox.send = send;
    return {
      receive: (text: string) => {
        if (!this.isSilent) this.#receive(mailbox, text);
      },
      leave: () => {
        if (mailbox.send === send) delete mailbox.send;
      },
    };
  }

  /** Who is listening to a topic, whether they are there or not. */
  listeners(topic: string): number {
    return [...this.#mailboxes.values()].filter(({ topics }) => topics.has(topic)).length;
  }

  /** How many names are connected right now. */
  get present(): number {
    return [...this.#mailboxes.values()].filter(({ send }) => send !== undefined).length;
  }

  #receive(mailbox: Mailbox, text: string): void {
    this.talk++;
    const { method, params } = JSON.parse(text) as {
      method?: string;
      params: Published & { topics: string[]; pairingTopic: string; sessionProposal: string };
    };
    // Some numbers are larger than JavaScript can count, so this one goes back as it came.
    const [, id = '0'] = /"id":"?(\d+)/.exec(text) ?? [];
    if (method === undefined) {
      mailbox.unconfirmed.delete(Number(id));
      return;
    }
    const reply = (result: unknown) => {
      mailbox.send?.(`{"id":${id},"jsonrpc":"2.0","result":${JSON.stringify(result)}}`);
    };
    switch (method) {
      case 'irn_subscribe':
        reply(subscriptionOf(params.topic));
        this.#listen(mailbox, [params.topic]);
        return;
      case 'irn_batchSubscribe':
        reply(params.topics.map(subscriptionOf));
        this.#listen(mailbox, params.topics);
        return;
      case 'irn_unsubscribe':
        mailbox.topics.delete(params.topic);
        reply(true);
        return;
      case 'irn_publish':
        reply(true);
        this.publish(params, mailbox);
        return;
      // Newer apps ask to connect with one message instead of two.
      case 'wc_proposeSession':
        reply(true);
        this.#listen(mailbox, [params.pairingTopic]);
        this.publish(
          { topic: params.pairingTopic, message: params.sessionProposal, tag: 1100, ttl: 300 },
          mailbox,
        );
        return;
      default: {
        // The real one does not say which question this is about.
        const error = { code: -32600, message: 'Failed to deserialize request' };
        mailbox.send?.(JSON.stringify({ id: 0, jsonrpc: '2.0', error }));
      }
    }
  }

  /** Passes a message on to everybody who listens, except the one who has sent it. */
  publish(content: Published, sender?: Mailbox): void {
    const message = { ...content, attestation: this.attest(content) };
    this.published.push(message);
    const others = [...this.#mailboxes.values()].filter(
      (one) => one !== sender && one.topics.has(message.topic),
    );
    if (others.length === 0) this.#waiting.push(message);
    for (const one of others) this.#deliver(one, message);
  }

  #deliver(mailbox: Mailbox, message: Published, id = ++this.#lastId): void {
    mailbox.unconfirmed.set(id, message);
    const { topic, message: sealed, tag, attestation } = message;
    const data = { topic, message: sealed, tag, attestation, publishedAt: 1 };
    const params = { id: subscriptionOf(topic), data };
    mailbox.send?.(JSON.stringify({ id, jsonrpc: '2.0', method: 'irn_subscription', params }));
  }

  #listen(mailbox: Mailbox, topics: readonly string[]): void {
    for (const topic of topics) {
      const isNew = !mailbox.topics.has(topic);
      mailbox.topics.add(topic);
      if (isNew) {
        const kept = this.#waiting.filter((message) => message.topic === topic);
        for (const message of kept) {
          this.#waiting.splice(this.#waiting.indexOf(message), 1);
          this.#deliver(mailbox, message);
        }
      }
      for (const [id, message] of mailbox.unconfirmed) {
        if (message.topic === topic && !isNew) this.#deliver(mailbox, message, id);
      }
    }
  }

  /** A computer with a WebSocket that leads here. All its connections can break at once. */
  computer(): { readonly WebSocket: typeof WebSocket; readonly drop: () => void } {
    const connect = (address: string, send: (text: string) => void) => this.connect(address, send);
    const sockets = new Set<FakeSocket>();
    class FakeSocket {
      readonly OPEN = 1;
      readyState = 0;
      onopen?: () => void;
      onclose?: () => void;
      onerror?: () => void;
      onmessage?: (event: { data: string }) => void;
      #line: ReturnType<typeof connect>;

      constructor(address: string) {
        sockets.add(this);
        setTimeout(() => {
          if (this.readyState !== 0) return;
          this.#line = connect(address, (data) => {
            setTimeout(() => {
              if (this.readyState === 1) this.onmessage?.({ data });
            }, 0);
          });
          this.readyState = this.#line ? 1 : 3;
          if (this.#line) this.onopen?.();
          else this.onerror?.();
        }, 0);
      }
      send(text: string): void {
        setTimeout(() => this.#line?.receive(text), 0);
      }
      close(): void {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.#line?.leave();
        sockets.delete(this);
        setTimeout(() => this.onclose?.(), 0);
      }
    }
    return {
      WebSocket: FakeSocket as unknown as typeof WebSocket,
      drop: () => {
        for (const socket of [...sockets]) socket.close();
      },
    };
  }
}

/** Two topics never have the same one. */
const subscriptionOf = (topic: string) => topic.slice(32) + topic.slice(0, 32);

/** The name in a proof. */
function nameIn(auth: string): string {
  const [, claims = ''] = auth.split('.');
  return (JSON.parse(atob(claims.replaceAll('-', '+').replaceAll('_', '/'))) as { iss: string })
    .iss;
}
