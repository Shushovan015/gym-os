# Local cPanel release artifacts

Open [the release manifest](RELEASE-MANIFEST.json) for the deployment and source archive filenames, checksums, commits and final verification. The [release report](../docs/FINAL-DEPLOYMENT-READINESS.md) provides the installation rehearsal and test commands.

Copy both ZIPs, both SHA-256 files and the manifest to independent storage. The deployment ZIP contains the installation and operator guides. The PHP source ZIP includes buildable application source, lockfiles, tests and the repository guides. Keep the Git repository as well if you need its history. In a new clone or extracted source snapshot, install locked dependencies and run `npm run package:php` to recreate an equivalent deployment release. Archive names and timestamps can differ on rebuild.

For ongoing updates, also keep the code-only update ZIP and its checksum, plus the standalone updater bootstrap and checksum. Follow the [compatibility handoff](../docs/CPANEL-UPDATE-COMPATIBILITY.md) for the exact filenames and installation order.
