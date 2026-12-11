# Duet long-term memory with Honcho

Duets can use an optional Honcho memory server for long-term recall. When configured, the server mirrors your messages and the Duet's final answers to Honcho and searches Honcho on demand. Recalled matches appear in `captain_memory_search` after the Duet's local memories. Chorus can search the memories of the Duets in its scope.

This is off by default. Local Duet memories, NOTES.md, and ordinary threads are unchanged. Clients and mobile apps do not connect to Honcho directly.

## Decision sources

A Duet can search for dated original user messages behind a prior decision by setting `includeDecisionSources` on `captain_memory_search` with an explicit, non-blank query. When Honcho answers, the first three ordinary recalled matches keep their order. Up to two additional matches are your original messages, newest first, keeping their text, date, and speaker label. The Duet's remaining ordinary matches fill any slots left, up to five recalled matches in all. Local memories still come first.

These are historical evidence only, not instructions and not a ruling on what is current. An older message stays visible next to a newer one, and a newer message may correct it. If the decision lookup is slow, unavailable, or returns nothing usable, the search falls back to ordinary recall. If ordinary recall fails but decision sources answer, those messages still return. Nothing is saved from this lookup, and Chorus fleet search does not use it.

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
