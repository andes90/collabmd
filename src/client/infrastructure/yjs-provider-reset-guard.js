const WEBSOCKET_OPEN_TIMEOUT_MS = 15_000;

export function guardProviderConnection(provider) {
  if (!provider || typeof provider.on !== 'function' || typeof provider.disconnect !== 'function') {
    return;
  }

  // y-websocket's inactivity check only runs after the upgrade completes.
  // Closing a stalled attempt lets the provider retry with its normal backoff.
  let openTimer;
  function watchOpeningSocket() {
    clearTimeout(openTimer);
    const socket = provider.ws;
    if (!provider.wsconnecting || !socket) return;
    openTimer = setTimeout(() => {
      if (provider.ws === socket && socket.readyState === socket.CONNECTING) socket.close();
    }, WEBSOCKET_OPEN_TIMEOUT_MS);
  }

  watchOpeningSocket();
  provider.on('status', watchOpeningSocket);
  provider.on('connection-close', (event) => {
    clearTimeout(openTimer);
    // A server restart is transient. Only a reset invalidates the room itself.
    if (event?.reason === 'Room reset') provider.disconnect();
  });
}
