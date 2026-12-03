# Device pairing and configuration export

The desktop accepts encrypted WebSocket connections on the API Gateway at `/v1/remote/connect`. A device pairs with a user-approved invitation and receives the `configuration` permission for exporting settings. The desktop checks the grant on the connection before serving an export.

| File | Owns |
|---|---|
| `RemoteAccessService.ts` | Accepts sockets from the gateway's `/v1/remote/connect` ws route, identity, sweep, connection registry |
| `RemoteAdvertisement.ts` | Publishes the actual Gateway port and public identity while LAN access is enabled; refreshes interface changes and withdraws on shutdown |
| `RemoteConnection.ts` | Per-connection RPC: hello/authenticate/refresh/ping, pairing, configuration export |
| `RemotePairing.ts` / `RemoteTokens.ts` / `deviceIdentity.ts` | Invitation + claim state, access tokens, Ed25519 identity file |
