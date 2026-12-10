# Local cPanel release artifacts

Open [the release report](../docs/FINAL-DEPLOYMENT-READINESS.md) for the final archive filename, checksum and source tag.

The ZIP and SHA-256 file live in this folder on the build machine. Keep offline copies of both files and the tagged Git source. In a new clone, install locked dependencies and run `npm run package:php` to recreate an equivalent release. Archive names and ZIP timestamps can differ on rebuild.
