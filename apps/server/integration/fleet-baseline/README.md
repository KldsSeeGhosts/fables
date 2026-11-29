# Fleet baseline

This benchmark uses disposable databases and does not seed from the live install.
The fixture reuses the transfer-budget event generator with distinct IDs per thread.
It models active, archived, settled, and delegated threads, plus eight Duets on the
main server and a Chorus with 24 historical remote route records on the peer.
