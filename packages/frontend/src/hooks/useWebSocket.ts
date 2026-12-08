import { useEffect, useRef, useState, useCallback } from 'react';
import { refreshAccessToken, useAuthStore } from '../store/auth';

interface UseWebSocketReturn {
  isConnected: boolean;
  sendMessage: (message: any) => void;
  subscribe: (notebookIds: string[]) => void;
  unsubscribe: (notebookIds: string[]) => void;
}

/**
 * WebSocket hook for real-time job updates
 */
export function useWebSocket(
  notebookId: string,
  onMessage: (message: any) => void
): UseWebSocketReturn {
  const token = useAuthStore(state => state.token);
  const onMessageRef = useRef(onMessage);
  useEffect(() => { onMessageRef.current = onMessage; }, [onMessage]);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const reconnectAttempts = useRef(0);
  const maxReconnectAttempts = 5;
  const baseReconnectDelay = 1000; // 1 second

  const connect = useCallback(() => {
    if (!notebookId) return;

    const { token: authToken, revision } = useAuthStore.getState();
    if (!authToken || authToken !== token) return;

    const wsUrl = `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws/jobs?token=${encodeURIComponent(authToken)}&notebookId=${encodeURIComponent(notebookId)}`;

    try {
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        console.log('WebSocket connected');
        setIsConnected(true);
        reconnectAttempts.current = 0;
      };

      ws.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data);
          onMessageRef.current(message);
        } catch (error) {
          console.error('Failed to parse WebSocket message:', error);
        }
      };

      ws.onclose = (event) => {
        console.log('WebSocket disconnected:', event.code, event.reason);
        setIsConnected(false);
        wsRef.current = null;

        if (event.code === 4002) {
          void refreshAccessToken(authToken, revision);
          return;
        }

        // Attempt reconnection with exponential backoff
        if (event.code !== 4001 && reconnectAttempts.current < maxReconnectAttempts) {
          const delay = baseReconnectDelay * Math.pow(2, reconnectAttempts.current);
          reconnectTimeoutRef.current = setTimeout(() => {
            reconnectAttempts.current++;
            console.log(`Reconnecting... (attempt ${reconnectAttempts.current})`);
            connect();
          }, delay);
        } else {
          console.warn('Max reconnection attempts reached');
        }
      };

      ws.onerror = (error) => {
        console.error('WebSocket error:', error);
      };
    } catch (error) {
      console.error('Failed to create WebSocket connection:', error);
    }
  }, [notebookId, token]);

  const sendMessage = useCallback((message: any) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(message));
    }
  }, []);

  const subscribe = useCallback((notebookIds: string[]) => {
    sendMessage({ type: 'subscribe', notebookIds });
  }, [sendMessage]);

  const unsubscribe = useCallback((notebookIds: string[]) => {
    sendMessage({ type: 'unsubscribe', notebookIds });
  }, [sendMessage]);

  // Connect on mount and when notebookId changes
  useEffect(() => {
    reconnectAttempts.current = 0;
    setIsConnected(false);
    connect();

    return () => {
      // Cleanup on unmount
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
      }
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.onmessage = null;
        wsRef.current.onopen = null;
        wsRef.current.close(1000, 'Component unmounted');
        wsRef.current = null;
      }
    };
  }, [connect]);

  return {
    isConnected,
    sendMessage,
    subscribe,
    unsubscribe,
  };
}