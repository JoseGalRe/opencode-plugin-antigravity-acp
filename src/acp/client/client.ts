import { client, PROTOCOL_VERSION } from '@agentclientprotocol/sdk';

import { AGY_ERRORS, CLIENT_INFO } from './client.types.ts';

import type { AgyClient, AgyClientHandlers, AgyErrorKind } from './client.types.ts';
import type {
  CreateElicitationResponse,
  InitializeResponse,
  PromptRequest,
  PromptResponse,
  RequestPermissionResponse,
  Stream,
} from '@agentclientprotocol/sdk';

const CANCELLED: RequestPermissionResponse = {
  outcome: {
    outcome: 'cancelled',
  },
};

const ELICITATION_CANCELLED: CreateElicitationResponse = {
  action: 'cancel',
};

/**
 * Which of `agy`'s known errors (`AGY_ERRORS`) a request failed with: the same JSON-RPC code and a message that starts
 * the same way. An error with the code but another message, such as another `-32002`, is none of them.
 *
 * @param error What the request rejected with.
 *
 * @returns The error's kind, or `undefined` for any other failure.
 */
export function agyErrorKind(error: unknown): AgyErrorKind | undefined {
  if (error === null || typeof error !== 'object') {
    return undefined;
  }

  const code: unknown = Reflect.get(error, 'code');
  const message: unknown = Reflect.get(error, 'message');

  if (typeof message !== 'string') {
    return undefined;
  }

  return Object.keys(AGY_ERRORS)
    .filter(isAgyErrorKind)
    .find((kind) => AGY_ERRORS[kind].code === code && message.startsWith(AGY_ERRORS[kind].message));
}

function isAgyErrorKind(key: string): key is AgyErrorKind {
  return Object.hasOwn(AGY_ERRORS, key);
}

/**
 * Connects to an ACP server over `stream`, runs `initialize`, and returns the client.
 *
 * @param stream The stream to connect to the ACP server.
 * @param handlers The handlers for the ACP client.
 *
 * @returns A promise that resolves to the ACP client.
 */
export async function connectAgyClient(stream: Stream, handlers: AgyClientHandlers): Promise<AgyClient> {
  // The cancellations of each session's running turn, which its permission requests follow.
  const turnSignals = new Map<string, AbortSignal>();

  const app = client({ name: CLIENT_INFO.name })
    .onNotification('session/update', ({ params }) => {
      handlers.onSessionUpdate(params);
    })
    .onRequest('session/request_permission', async ({ params, signal }) => {
      const turn = turnSignals.get(params.sessionId);
      const cancelled = turn ? AbortSignal.any([signal, turn]) : signal;

      if (cancelled.aborted) {
        return CANCELLED;
      }

      const whenCancelled = new Promise<RequestPermissionResponse>((resolve) => {
        cancelled.addEventListener('abort', () => resolve(CANCELLED), { once: true });
      });

      return Promise.race([handlers.requestPermission(params, cancelled), whenCancelled]);
    });

  const { elicit, fileSystem } = handlers;

  if (elicit) {
    app.onRequest('elicitation/create', async ({ params, signal }) => {
      // A form tied to a session (`agy`'s questions are) follows that session's turn; a request-scoped one does not.
      const sessionId: unknown = 'sessionId' in params ? params.sessionId : undefined;
      const turn = typeof sessionId === 'string' ? turnSignals.get(sessionId) : undefined;
      const cancelled = turn ? AbortSignal.any([signal, turn]) : signal;

      if (cancelled.aborted) {
        return ELICITATION_CANCELLED;
      }

      const whenCancelled = new Promise<CreateElicitationResponse>((resolve) => {
        cancelled.addEventListener('abort', () => resolve(ELICITATION_CANCELLED), { once: true });
      });

      return Promise.race([elicit(params, cancelled), whenCancelled]);
    });
  }

  if (fileSystem) {
    app
      .onRequest('fs/read_text_file', ({ params, signal }) => fileSystem.readTextFile(params, signal))
      .onRequest('fs/write_text_file', ({ params, signal }) => fileSystem.writeTextFile(params, signal));
  }

  const connection = app.connect(stream);

  const { agent } = connection;

  let initialized: InitializeResponse;

  try {
    initialized = await agent.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {
        fs: {
          readTextFile: fileSystem !== undefined,
          writeTextFile: fileSystem !== undefined,
        },
        terminal: false,
        ...(elicit ? { elicitation: { form: {} } } : {}),
      },
      clientInfo: CLIENT_INFO,
    });
  } catch (error: unknown) {
    connection.close(error);

    throw error;
  }

  if (initialized.protocolVersion !== PROTOCOL_VERSION) {
    const error = new Error(
      `agy acp answered ACP protocol version ${initialized.protocolVersion}; this plugin speaks version ${PROTOCOL_VERSION}`,
    );

    connection.close(error);

    throw error;
  }

  async function prompt(request: PromptRequest, signal?: AbortSignal): Promise<PromptResponse> {
    const turn = new AbortController();

    const cancel = () => {
      turn.abort();
      void agent.notify('session/cancel', { sessionId: request.sessionId }).catch(() => {
        // The connection is gone, and the pending prompt rejects with that.
      });
    };

    turnSignals.set(request.sessionId, turn.signal);

    if (signal?.aborted) {
      cancel();
    } else {
      signal?.addEventListener('abort', cancel, { once: true });
    }

    try {
      return await agent.request('session/prompt', request);
    } finally {
      signal?.removeEventListener('abort', cancel);

      if (turnSignals.get(request.sessionId) === turn.signal) {
        turnSignals.delete(request.sessionId);
      }
    }
  }

  return {
    agent: initialized,
    newSession: (request) => agent.request('session/new', request),
    loadSession: (request) => agent.request('session/load', request),
    resumeSession: (request) => agent.request('session/resume', request),
    forkSession: (request) => agent.request('session/fork', request),
    listSessions: (request) => agent.request('session/list', request),
    closeSession: async (request) => {
      await agent.request('session/close', request);
    },
    setConfigOption: (request) => agent.request('session/set_config_option', request),
    prompt,
    closed: connection.closed,
    close: (error) => connection.close(error),
  };
}
