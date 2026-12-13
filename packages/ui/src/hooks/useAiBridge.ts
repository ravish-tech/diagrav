import type { DiagramCommand, DiagramDocument, Diagrav } from '@diagrav/core';
import { toast } from 'jenni-react';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

export type BridgeStatus = 'disconnected' | 'connecting' | 'connected';

const DEFAULT_BRIDGE_URL = 'ws://127.0.0.1:4175';

/**
 * Connects the browser Studio (`@diagrav/ui`) to the live `@diagrav/mcp` WebSocket bridge.
 * Incoming AI commands run through the studio's CommandEngine so every AI edit is live & Undoable.
 * Only structural changes (`nodes`, `edges`, `meta`) are synced upstream — viewport pan/zoom frames
 * are never broadcast so MCP undo history is preserved and WebSocket traffic stays minimal.
 */
export function useAiBridge(diagravRef: RefObject<Diagrav | null>, doc: DiagramDocument) {
  const [status, setStatus] = useState<BridgeStatus>('disconnected');
  const wsRef = useRef<WebSocket | null>(null);
  const applyingRemoteRef = useRef(false);
  const lastSyncedRef = useRef<{
    nodes: DiagramDocument['nodes'];
    edges: DiagramDocument['edges'];
    meta: DiagramDocument['meta'];
  } | null>(null);

  const disconnect = useCallback(() => {
    const ws = wsRef.current;
    wsRef.current = null;
    lastSyncedRef.current = null;
    if (ws) {
      ws.onclose = null;
      ws.onerror = null;
      ws.onmessage = null;
      ws.close();
    }
    setStatus('disconnected');
  }, []);

  const connect = useCallback(
    (url = DEFAULT_BRIDGE_URL) => {
      disconnect();
      setStatus('connecting');
      try {
        const ws = new WebSocket(url);
        wsRef.current = ws;

        ws.onopen = () => {
          setStatus('connected');
          toast.success('Connected to @diagrav/mcp live bridge');
          const current = diagravRef.current?.getDocument();
          if (current) {
            lastSyncedRef.current = {
              nodes: current.nodes,
              edges: current.edges,
              meta: current.meta,
            };
            ws.send(JSON.stringify({ type: 'sync', document: current }));
          }
        };

        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(String(ev.data)) as
              | { type: 'command'; command: DiagramCommand }
              | { type: 'undo' }
              | { type: 'redo' };
            const instance = diagravRef.current;
            if (!instance) return;
            applyingRemoteRef.current = true;
            try {
              if (msg.type === 'command') {
                instance.execute(msg.command);
              } else if (msg.type === 'undo') {
                instance.undo();
              } else if (msg.type === 'redo') {
                instance.redo();
              }
              const after = instance.getDocument();
              lastSyncedRef.current = {
                nodes: after.nodes,
                edges: after.edges,
                meta: after.meta,
              };
            } finally {
              applyingRemoteRef.current = false;
            }
          } catch {
            // ignore malformed bridge message
          }
        };

        ws.onerror = () => {
          toast.error('AI Bridge unavailable (start @diagrav/mcp first)');
          disconnect();
        };

        ws.onclose = () => {
          if (wsRef.current === ws) {
            wsRef.current = null;
            setStatus('disconnected');
          }
        };
      } catch {
        toast.error('Failed to open AI Bridge WebSocket');
        setStatus('disconnected');
      }
    },
    [diagravRef, disconnect],
  );

  // Sync local structural edits (never pure viewport pan/zoom frames) to MCP server
  useEffect(() => {
    if (status !== 'connected' || applyingRemoteRef.current) return;
    const prev = lastSyncedRef.current;
    if (prev && prev.nodes === doc.nodes && prev.edges === doc.edges && prev.meta === doc.meta) {
      return;
    }
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      lastSyncedRef.current = { nodes: doc.nodes, edges: doc.edges, meta: doc.meta };
      ws.send(JSON.stringify({ type: 'sync', document: doc }));
    }
  }, [doc, status]);

  useEffect(() => () => disconnect(), [disconnect]);

  const toggle = useCallback(() => {
    if (status === 'disconnected') connect();
    else disconnect();
  }, [status, connect, disconnect]);

  return { status, toggle };
}
