# Source upload performance

Compared the previous and updated SourcePilot backends using local PostgreSQL with pgvector, Redis, the same synthetic documents, and an OpenAI-compatible test endpoint that added 120 ms per embedding request. Each workload was sent as multipart uploads after the worker had been idle for at least five seconds. Both backends used a test schema that could store the full DOCX MIME type. Each row is one measured run.

## End-to-end timings

Times are in milliseconds. For the concurrent batch, acknowledgement and ready are the times for the last file, and first passage is the earliest result from any file. The benchmark checked every 45 ms for the first matching passage with a stored vector. A separate browser test verified that the indexed files appear in vector and hybrid search.

| Workload | Acknowledgement before → after | First searchable passage before → after | Ready before → after | Embedding requests before → after |
| --- | ---: | ---: | ---: | ---: |
| Small PDF (8 KiB, 1 page) | 61 → 32 | 5,005 → 342 | 5,005 → 342 | 1 → 1 |
| Large PDF (8 MiB, 30 pages) | 164 → 167 | 4,934 → 762 | 8,737 → 762 | 30 → 1 |
| DOCX (6 KiB) | 32 → 34 | 5,170 → 374 | 5,839 → 374 | 6 → 1 |
| Three concurrent files (PDF, DOCX, TXT) | 178 → 82 | 4,776 → 330 | 6,744 → 526 | 15 → 3 |

## Stage timings

Each pair is before → after in milliseconds. Processing is measured from worker start through readiness and includes stage updates and other intervening work. Zero indicates a duration below the timer's millisecond resolution. For the mixed batch, the stage timings shown are for the DOCX.

| Workload | Transfer | Queue wait | Extraction | Document preparation | Chunking | Embeddings | Indexing | Processing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Small PDF | 5 → 3 | 4,664 → 76 | 56 → 12 | 10 → 5 | 1 → 0 | 162 → 129 | 11 → 17 | 253 → 199 |
| Large PDF | 77 → 82 | 4,458 → 219 | 151 → 155 | 2 → 5 | 1 → 1 | 3,785 → 135 | 151 → 35 | 4,100 → 367 |
| DOCX | 3 → 6 | 4,595 → 99 | 407 → 48 | 3 → 5 | 0 → 0 | 752 → 126 | 35 → 13 | 1,209 → 228 |
| DOCX in concurrent batch | 5 → 2 | 5,704 → 230 | 48 → 34 | 3 → 4 | 1 → 0 | 751 → 125 | 30 → 13 | 840 → 204 |

Queue wait and serial embedding requests accounted for most of the time. The updated worker can process two independent sources at a time by default, and batches vectors and database writes. Each file becomes searchable when its index commits, while other files can continue processing. Upload response and transfer times were broadly similar for individual files.

One separate TXT upload using the app’s configured provider took 25.23 s to become ready before the changes and 2.92 s after. This was a single local comparison. Latency depends on the provider, file, and queue load. Direct audio and video file uploads are unavailable through this route, so media transcription performance was outside this benchmark.
