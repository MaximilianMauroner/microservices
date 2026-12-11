# Artifact Publisher

Tests in `test/products/publisher` check capability URLs, upload protocols,
expiry, signed redirects, and cleanup. `config.ts` lists the variables. The
`file-upload` skill shows client usage.

## Decisions

- Legacy clients can still replace HTML through the multipart endpoint. Keep it
  until those clients stop using it.
- Shortening a file's expiry does not revoke a signed URL that was already
  issued. Revoke the capability to stop access.
- The browser never receives the native upload token.
- The production CDN leaves HTML caching disabled.
- A file replacement keeps the file's ID, filename, URL, and expiry. Each body
  gets a new key. Earlier bodies stay until the file is deleted or expires.
  Change the expiry with the existing PATCH route.
- Files download by default. PNG, JPEG, WebP, and GIF images, common audio,
  RSS and XML feeds, and PDFs are served inline with their stored type, so
  podcast apps show covers. SVG and HTML stay downloads. Inline XML can run
  XHTML script in a browser. On the storage origin no credentials or other
  objects are reachable without a signature. Tools-origin responses add
  `Content-Security-Policy: sandbox`.

## Bucket CORS

The private bucket needs this rule so sandboxed artifact pages (opaque origin)
can play media. Every read still needs a short-lived signature. The production
Tigris bucket has it.

```json
{
  "CORSRules": [{
    "AllowedOrigins": ["*"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["Accept-Ranges", "Content-Range", "Content-Length", "Content-Type", "ETag"],
    "MaxAgeSeconds": 300
  }]
}
```
