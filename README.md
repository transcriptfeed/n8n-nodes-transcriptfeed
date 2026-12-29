# n8n-nodes-transcriptfeed

MIT-licensed n8n community node (`usableAsTool: true`) and importable workflow templates for the [TranscriptFeed YouTube Transcript API](https://transcriptfeed.com) (`v1.0.0`).

> **Tip:** To connect n8n AI Agents directly over MCP, use the built-in Streamable HTTP endpoint at `https://transcriptfeed.com/mcp` (see the [MCP Setup Guide](https://transcriptfeed.com/mcp-guide)).

## Installation

In n8n, open **Settings → Community Nodes → Install** and enter:

```text
n8n-nodes-transcriptfeed
```

Or install from source / npm into your n8n custom extensions directory:

```bash
npm install n8n-nodes-transcriptfeed
```

## Credentials (`TranscriptFeed API`)

Create a `tf_` API key at [transcriptfeed.com/sign-up](https://transcriptfeed.com/sign-up) (`100 cr` 90-day trial, no card required). Configure the **TranscriptFeed API** credential in n8n:

- Sends `Authorization: Bearer {{$credentials.apiKey}}` on every request.
- Tests connectivity via `GET https://transcriptfeed.com/v1/account` (`0 credits`).

## Supported Operations (8 Read & Discovery Operations)

| Resource | Operation | Endpoint | Credits |
| --- | --- | --- | --- |
| Transcript | Get | `GET /v1/youtube/transcript` | `1 cr` live / `0.5 cr` cached |
| Transcript | Batch | `POST /v1/youtube/transcripts/batch` | `1 cr` live / `0.5 cr` cached per unique video (`0 cr` discovery) |
| Video | Get Metadata | `GET /v1/youtube/video` | `1 cr` live / `0.5 cr` cached |
| Channel | Get Latest (RSS) | `GET /v1/youtube/channel/latest` | `0 cr` direct RSS (within daily caps) |
| Channel | List Videos | `GET /v1/youtube/channel/videos` | `1 cr` live / `0.5 cr` cached |
| Playlist | Get Videos | `GET /v1/youtube/playlist` | `1 cr` live / `0.5 cr` cached |
| Search | Search Videos | `GET /v1/youtube/search` | `1 cr` live / `0.5 cr` cached |
| Comment | Get Comments | `GET /v1/youtube/comments` | `1 cr` live / `0.5 cr` cached (`0 cr` when disabled) |

Features:

- Supports `json`, `markdown`, `srt`, and `text` outputs with `lang` fallback lists (`en,auto`), `strip_noise`, deterministic chapter-aware RAG chunks (`chunk_tokens`, `overlap_tokens`, `include_segments=false`), and optional `Idempotency-Key` headers.
- Enforces client-side validation for mutually exclusive batch sources (`video_ids` / `playlist` / `channel`), chunk overlap rules, and `include_timestamps` compatibility.
- Sets `usableAsTool: true` so the node attaches directly to n8n AI Agent workflows.

## Importable Workflow Templates

Import either JSON file from **Workflows → Import from File**:

- [`workflows/youtube-rag-ingestion.json`](workflows/youtube-rag-ingestion.json) — expands a YouTube playlist synchronously via `transcript:batch` (`chunk_tokens: 512`, `overlap_tokens: 64`, `strip_noise: true`, `include_segments: false`) and flattens chunks into vector-DB-ready records with `timestamp_url` metadata.
- [`workflows/youtube-channel-digest.json`](workflows/youtube-channel-digest.json) — polls `channel:getLatest` (`0 cr` RSS) every 6 hours, deduplicates unseen uploads in workflow static data, fetches Markdown transcripts (`strip_noise: true`), and formats digest previews.

## Development

```bash
npm install
npm run build
```

## Pricing Summary

- **Trial:** `100 cr` for 90 days (max 10 IDs/batch, STT disabled).
- **Non-expiring PAYG packs:** Starter `$10 / 5K` (`$2.00/1K`), Growth `$35 / 25K` (`$1.40/1K`), Pro `$110 / 100K` (`$1.10/1K`), Scale `$450 / 500K` (`$0.90/1K`).
- **Metering:** `0.5 cr` cached · `0 cr` confirmed 4xx/5xx errors & direct RSS · `6 cr/min` (`0.1 cr/s`, 10s min, <=45m) opt-in Whisper STT fallback · `0.125 cr/poll` Channel Monitors (Beta, REST `/v1/monitors`).

## Links

- Documentation: https://transcriptfeed.com/docs
- n8n & Dify Integration Guide: https://transcriptfeed.com/guides/youtube-transcripts-n8n-dify
- MCP Setup Guide: https://transcriptfeed.com/mcp-guide
- Dify Marketplace Plugin: https://marketplace.dify.ai/plugin/transcriptfeed/transcriptfeed
- Public Docs & Guides: https://github.com/transcriptfeed/docs
- MCP stdio Proxy & Skills: https://github.com/transcriptfeed/transcriptfeed-mcp

## Independence & License

TranscriptFeed is an independent API project unaffiliated with Google LLC or YouTube.

This package is licensed under the [MIT License](LICENSE).
