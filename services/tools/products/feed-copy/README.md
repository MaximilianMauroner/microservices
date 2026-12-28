# Feed copy

The last known state of Arnulf Feed, a private phone app whose own server is a VM.
When the VM is down, the app reads this copy. It is read-only: nothing here goes
back to the VM. The script that sends it lives in the arnulf-studio repository.

Everything lives under `arnulf-feed/` in the Tools bucket. There is no database
table. Each new state deletes the media that it no longer names.

| Request under `/api/feed-copy` | Token | Purpose |
| --- | --- | --- |
| `POST /missing` | write | Which of these media paths are not stored yet |
| `PUT /m/...` | write | Store one picture or video |
| `PUT /state` | write | Replace the state and delete unused media |
| `GET /api/<name>`, `GET /m/...` | read | The same paths as on the VM. `X-Feed-Saved` holds the time of the copy |

Set `FEED_COPY_WRITE_TOKEN` (VM) and `FEED_COPY_READ_TOKEN` (phone). They must
differ and have at least 32 characters each. Otherwise every request here answers
503, the log says why, and the rest of Tools works.
