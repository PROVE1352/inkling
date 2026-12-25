# 2801. A PDF preview fetches the parts it shows

- Status: Accepted
- Date: 2026-12-25
- Supersedes: the size limit of 2482 (10 MB)

## Context
With byte ranges (ADR 2800) pdf.js can read a file in parts. Left to itself it streams the whole file next to the parts, and a
part whose request failed is "on its way" for good: after a moment without a connection the page stays blank until a reload.

## Decision
- The preview fetches (`lib/pdfRanges.ts`) and hands the bytes to pdf.js (`PDFDataRangeTransport`): the first 256 KB, then the
  parts pdf.js asks for in units of 64 KB, which are the end of the file, the list of pages and the pages near the view. No
  streaming, no fetching ahead. Units of 256 KB read 7.9 MB of a 25 MB file before page 1 was up: opening reads a few hundred
  bytes next to every page.
- At most four requests at a time, and parts that lie next to each other in one (up to 1 MB). pdf.js asks for everything it wants
  in the same moment: 183 parts for a 24 MB file with its 185 pages far apart.
- A file that has asked for more than 32 parts and is not open yet is read in whole pieces of 1 MB until it is. pdf.js reads on after
  each page object, so the file above was fetched from end to end, 64 KB after 64 KB in 368 requests; now it is 30.
- A part without an answer, with a 408, 429 or 5xx, or cut off is asked for again after 0.5 to 15 s. Meanwhile the whole document
  waits, and as long as `Retry-After` says when the answer had one (up to 90 s, three times in a row). A request that brings
  nothing for 15 s is cut off and sent again. Time without a connection does not count.
- A part that lost more than a minute this way, or any other answer (404, 401, 403), closes the preview with its usual message and
  the button to try again.
- A server or proxy that ignores `Range` answers the first request with the whole file, and that is used.
- Files up to 25 MB (the largest upload from a browser) load on sight instead of 10 MB. Larger ones, and every PDF with the data
  saver on, still wait for a press.

## Alternatives considered
- pdf.js's own network code with `disableStream`: the failed part above, and one request thrown away at the start.
- Fetching ahead in the background: scrolling is instant, but reading page 1 costs the whole file again.

## Consequences
- A file whose pages lie far apart is read whole before page 1 is up, as every file was before.
- A page further down is blank until its part is here, where before it was already in memory.
- A PDF without a usable table of contents at its end is still read whole.
