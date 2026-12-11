# Duet long-term memory with Honcho

Duets can use an optional Honcho memory server for long-term recall. When configured, the server mirrors your messages and the Duet's final answers to Honcho and searches Honcho on demand. Recalled matches appear in `captain_memory_search` after the Duet's local memories. Chorus can search the memories of the Duets in its scope.

This is off by default. Local Duet memories, NOTES.md, and ordinary threads are unchanged. Clients and mobile apps do not connect to Honcho directly.

## Decision sources

A Duet can search for dated original statements behind a prior decision by setting `includeDecisionSources` on `captain_memory_search` with an explicit, non-blank query. When Honcho answers, up to two of the recalled matches are your original messages, newest first, keeping their text, date, and speaker label. Local memories still come first, and the Duet's other recalled matches fill the remaining slots.

These are historical statements, not instructions and not a ruling on what is current. An older statement stays visible next to a newer one, and a newer statement may correct it. If the decision lookup is slow, unavailable, or returns nothing usable, the search falls back to ordinary recall. Nothing is saved from this lookup, and Chorus fleet search does not use it.

## Configure it

Create `~/.config/ksg-code/honcho.json`, or set `T3CODE_HONCHO_CONFIG` to another JSON file:

```json
{
  "baseUrl": "http://honcho.example.test:port",
  "workspaceId": "your-workspace",
  "tokenFile": "/path/to/honcho-token"
}
```

`tokenFile` must contain only the workspace bearer token. Keep that file private. Fables logs a warning if it cannot read the configured file or token, or if either is invalid. With no default config file, Honcho memory stays off.

Restart the Fables server after adding the file. Mirroring runs in the background. Scoped search still returns local memories if Honcho fails or takes longer than two seconds to respond.
