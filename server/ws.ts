/**
 * WebSocket hub: browsers subscribe to sessions and receive a snapshot followed
 * by live events. Subscribing never starts Claude Code, so refreshing or
 * reconnecting cannot create duplicate processes.
 */
import type { Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import type { ServerMessage } from '../shared/api';
import { HttpError } from './errors';
import { checkUpgrade } from './security';
import type { SessionManager } from './sessions';
import type { Store } from './store';

const ClientMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('subscribe'), projectId: z.string().max(100), sessionId: z.string().max(100) }),
  z.object({ type: z.literal('unsubscribe'), sessionId: z.string().max(100) }),
]);

export function attachWebSocket(server: Server, deps: { port: number; token: string; manager: SessionManager; store: Store }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url ?? '/', 'http://localhost').pathname !== '/ws') return; // e.g. Vite HMR
    if (!checkUpgrade(req, deps.port, deps.token)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws));
  });

  function onConnection(ws: WebSocket) {
    const subs = new Map<string, () => void>();
    const send = (m: ServerMessage) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
    };
    const offGlobal = deps.manager.onGlobal(send);
    for (const m of deps.manager.currentStatuses()) send(m);
    let alive = true;
    const heartbeat = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 20_000);
    ws.on('pong', () => (alive = true));

    ws.on('message', async (raw) => {
      let msg: z.infer<typeof ClientMessage>;
      try {
        msg = ClientMessage.parse(JSON.parse(String(raw)));
      } catch {
        return send({ type: 'error', message: 'Malformed message' });
      }
      if (msg.type === 'unsubscribe') {
        subs.get(msg.sessionId)?.();
        subs.delete(msg.sessionId);
        return;
      }
      try {
        const project = deps.store.getProject(msg.projectId);
        await deps.manager.load(project, msg.sessionId);
        subs.get(msg.sessionId)?.();
        subs.set(msg.sessionId, deps.manager.subscribe(msg.sessionId, send));
      } catch (err) {
        send({ type: 'error', sessionId: msg.sessionId, message: err instanceof HttpError ? err.message : 'Could not open session' });
      }
    });

    ws.on('close', () => {
      clearInterval(heartbeat);
      offGlobal();
      for (const off of subs.values()) off();
    });
  }

  return wss;
}
