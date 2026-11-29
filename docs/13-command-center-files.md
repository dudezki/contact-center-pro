# Command Center attachments and activity log

The Command Center can read images and documents, and it shows its work while it answers.

## Attaching files

- Three ways to attach: the paperclip in the message box, dropping files on the box, or pasting a screenshot (Ctrl/Cmd+V). The full page and the floating chat behave the same way (`web/Composer.vue`).
- Files upload as soon as they are added and show as chips. Images show a thumbnail; other files show their name and size. A chip can be removed before sending, which deletes the upload.
- Up to 4 files per question, 4 MB each. Accepted: PNG, JPEG, WebP, GIF, PDF, and plain text, CSV, Markdown or JSON.
- Photos are scaled to at most 2048 px and re-encoded in the browser before upload. This keeps them small and drops metadata such as GPS location.
- A question can be just files. The question then defaults to "What does this file show?".

## How the model reads them

| Provider | Images | PDF | Text, CSV, Markdown, JSON |
| --- | --- | --- | --- |
| Claude (platform or workspace key) | Image input | Document input | Text document (first 200,000 characters) |
| OpenAI | Image input | File input | Text in the question |
| Google AI, Ollama | Image input (needs a vision model on Ollama) | Not read. The model is told it could not open the PDF | Text in the question |

Follow-up questions send the earlier attachments again, newest first, up to 8 files and 20 MB per request. An earlier file that was deleted is named as missing and does not fail the question.

**Basic mode** (no model connected) cannot look inside files. It answers the rest of the question with its fixed rules, says it could not read the files, and points to Settings, Integrations.

## Storage

Files are stored in Postgres (`dashboard.assistant_files`, migration 015), next to the chats they belong to.

- **Why the database and not a bucket.** A Vercel function has no lasting disk. A public bucket (or public Vercel Blob) puts files behind URLs anyone holding the link can open. In the database each file gets the same row-level security, tenant scoping and session check as the chat, and it is deleted with the chat. No new service or key is needed.
- **The cost is database space.** The Neon Free plan has 0.5 GB, so limits are small: 40 MB per person per workspace, 250 MB per workspace, 20 uploads a minute per person. Files expire after 30 days. Files that were never sent with a question are removed after a day. Cleanup runs on each upload, so no scheduled job is needed.
- **When to move.** If attachments grow past what the database should hold, move the bytes to private object storage (S3, R2, or private Vercel Blob), keep the metadata row, and stream downloads through the same API endpoint. Nothing in the browser changes.
- The 4 MB file limit stays under Vercel's 4.5 MB request body limit.

## Safety

There is no malware scanner, so the design keeps files from doing anything:

- The type is decided from the file's bytes (image and PDF signatures). Text types must also be valid UTF-8 with no binary control characters, and JSON must parse. The file name and the browser's claimed type are not trusted. SVG, HTML, Office documents, archives and executables are refused.
- The server never parses or renders a file. It passes the bytes to the model provider as data.
- Only the uploader can fetch, use or delete a file, and only in that workspace. Everyone else gets 404, admins included.
- Downloads are sent with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` and `Cross-Origin-Resource-Policy: same-origin`. Only raster images display inline. Everything else downloads as an attachment.
- URLs contain only the workspace id and a random file id. They never contain names, tokens or signatures. Uploads need the same origin check and `X-Dashboard-Action` header as every other write, and each upload is written to the audit log.

| Endpoint | Purpose |
| --- | --- |
| `POST /api/tenants/:id/assistant/files` | Upload. The raw file is the body, and the URI-encoded name goes in `X-File-Name`. Returns `{ id, name, type, size }` |
| `GET /api/tenants/:id/assistant/files/:file` | The owner's file |
| `DELETE /api/tenants/:id/assistant/files/:file` | Remove an upload |
| `POST /api/tenants/:id/assistant` | A question's `files` is a list of upload ids (user turns only, up to 4) |

## Activity log and thinking

While the assistant works, the answer area shows a live log, as chat and coding agents do. It shows a spinner and the current step ("Reading Call dashboard…"), the elapsed seconds, a summary of the model's reasoning, and then the answer text as it is written. When the answer is in, the log folds into one line, such as "Worked for 4s · 11 steps", which can be opened again. Saved chats keep the steps and up to 6,000 characters of reasoning, so a reopened chat shows them too.

- **Reasoning.** Claude returns a readable summary of its thinking (`thinking.display: "summarized"`). The raw chain of thought is never available. The other providers do not expose reasoning on this endpoint, so only their steps show.
- **Streaming.** `POST /assistant` with `Accept: application/x-ndjson` streams one JSON event per line:
  - `{type:'step', step}` (the same id is sent again when its status changes)
  - `{type:'thinking', text}` and `{type:'text', text}` deltas
  - `{type:'discard'}` when streamed text was a note before a tool call rather than the answer
  - then `{type:'done', reply, sources, chatId, activity, thinking}`, or `{type:'error', code}`

  Checks that fail before the first event still return a normal JSON error. Without the header the endpoint returns one JSON object, as before. The Vercel function sets `supportsResponseStreaming`.
- **Step model** (`server/activity.ts`, shared with the AI Layer agents): `{ id, kind: 'read' | 'file' | 'agent' | 'note' | 'error', label, status: 'running' | 'done' | 'error', parent?, agent?, detail?, startedAt, endedAt? }`. Each AI Layer hand-off records a `kind: 'agent'` step ("Asking Campaign analyst"). A hand-off made by another agent is created through `activity.child(stepId, agentName)`, so it carries `parent` and `agent`, and the log nests it under the calling step. Steps hold labels only, never tool results or file contents.
- Screen readers hear the finished answer once. The streaming copy is hidden from them so it is not read out token by token.
