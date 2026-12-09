export class CdpClient {
  constructor(url, { timeout = 15_000 } = {}) {
    this.url = url;
    this.defaultTimeout = timeout;
    this.socket = null;
    this.nextId = 1;
    this.pending = new Map();
  }

  async connect() {
    if (this.socket?.readyState === WebSocket.OPEN) return this;

    this.socket = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out connecting to CDP at ${this.url}`));
      }, this.defaultTimeout);

      this.socket.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });

      this.socket.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error(`Unable to connect to CDP at ${this.url}`));
      }, { once: true });
    });

    this.socket.addEventListener('message', (event) => this.#handleMessage(event.data));
    this.socket.addEventListener('close', () => this.#rejectPending('CDP connection closed.'));
    this.socket.addEventListener('error', () => this.#rejectPending('CDP connection failed.'));
    return this;
  }

  call(method, params = {}, timeout = this.defaultTimeout) {
    if (this.socket?.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP client is not connected.'));
    }

    const id = this.nextId;
    this.nextId += 1;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out after ${timeout}ms.`));
      }, timeout);

      this.pending.set(id, { method, resolve, reject, timer });
      try {
        this.socket.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error(`Unable to send CDP ${method}: ${error.message}`));
      }
    });
  }

  close() {
    if (this.socket && this.socket.readyState <= WebSocket.OPEN) {
      this.socket.close();
    }
  }

  async #handleMessage(raw) {
    let message;
    try {
      const text = typeof raw === 'string'
        ? raw
        : typeof raw?.text === 'function'
          ? await raw.text()
          : raw.toString();
      message = JSON.parse(text);
    } catch {
      return;
    }

    if (!message.id) return;
    const pending = this.pending.get(message.id);
    if (!pending) return;

    clearTimeout(pending.timer);
    this.pending.delete(message.id);

    if (message.error) {
      pending.reject(new Error(`CDP ${pending.method} failed: ${message.error.message}`));
      return;
    }

    pending.resolve(message.result ?? {});
  }

  #rejectPending(reason) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
    }
    this.pending.clear();
  }
}

export async function withCdp(url, callback, options) {
  const client = await new CdpClient(url, options).connect();
  try {
    return await callback(client);
  } finally {
    client.close();
  }
}

export async function evaluate(client, expression, { awaitPromise = false, timeout = 15_000 } = {}) {
  const response = await client.call('Runtime.evaluate', {
    expression,
    awaitPromise,
    returnByValue: true,
    userGesture: false,
  }, timeout);

  if (response.exceptionDetails) {
    const description = response.exceptionDetails.exception?.description
      ?? response.exceptionDetails.text
      ?? 'JavaScript evaluation failed.';
    throw new Error(description);
  }

  return response.result?.value;
}
