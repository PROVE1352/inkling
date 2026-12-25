# 2800. File bytes are asked for every time, and in parts

- Status: Accepted
- Date: 2026-12-25
- Amends: 0752 (files were outside its policy), 1171 (files of public links answer parts as well)

## Context
`GET /files/:id` answered `private, max-age=31536000, immutable`: a browser kept a picture for a year without asking, so it
stayed after its page was made private or deleted, and the next account on the same browser had it too (KNOWN-ISSUES C-Info).
It answered no byte ranges, so page 1 of a PDF waited for the whole file (PDFVIEW-2).

## Decision
- One function sends the bytes for `/files/:id` and both file routes of public links (`fileSend.ts`). It knows nothing about
  permissions. The routes call it last, after every check they had, on **every** request: a 304 and a 206 are answers about a
  file the caller may read now. Without the right the answer is the same 404 (401) as before, with no size and no ETag in it.
- Signed-in files: `Cache-Control: private, no-cache` with a strong ETag (the file's id; an upload is never rewritten). The
  browser keeps the bytes and asks before each use: 304 without a body.
- Public links keep their short cache (at most 5 minutes, ADR 1170 and 1171), now with the ETag in quotes, so asking again after
  that costs a 304.
- One range (`bytes=a-b`, `a-`, `-n`) answers 206; a start past the end 416; several ranges, another unit or an `If-Range` of
  another version the whole file with 200, as RFC 9110 allows. `Content-Length` is the size on disk.

## Alternatives considered
- A short `max-age` (a minute) instead of asking: no request while it lasts, but a page made private stays readable for that
  long, and the point was that taking a right away works at once.
- Signed addresses that expire: pictures inside documents would need rewriting for every reader.
- Several ranges in one answer (`multipart/byteranges`): pdf.js and media players do not ask for it.

## Consequences
- Opening a page again asks once per picture. These requests have a limit of their own (ADR 2805).
- Copies a browser stored under the old header stay valid for it until they are a year old or its cache is cleared.
