import "./verify-php-bundle.mjs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const backend = join(root, "backend");
const template = join(backend, "deploy", "shared-hosting");
const update = process.argv[2] === "--update";
if (!existsSync(join(backend, "vendor", "autoload.php"))) {
  throw new Error("Install production Composer dependencies in backend before packaging.");
}
const manifest = JSON.parse(readFileSync(join(backend, "composer.lock"), "utf8"));
const installed = JSON.parse(readFileSync(join(backend, "vendor", "composer", "installed.json"), "utf8"));
const versions = (packages) => packages.map(({ name, version }) => `${name}@${version}`).sort().join("\n");
if (versions(manifest.packages) !== versions(installed.packages)) {
  throw new Error("Composer dependencies differ from the production lock. Run composer install --no-dev in backend.");
}
const workDirectory = join(root, ".runtime");
const outputParent = join(root, "releases");
mkdirSync(workDirectory, { recursive: true });
mkdirSync(outputParent, { recursive: true });
const release = mkdtempSync(join(workDirectory, update ? "aa-health-club-update-" : "aa-health-club-"));
const publicRoot = join(release, "public_html");
const privateRoot = join(release, "gym-private");

cpSync(join(root, "dist"), publicRoot, { recursive: true });
if (update) {
  mkdirSync(join(publicRoot, "api"));
  cpSync(join(template, "public", "api", "index.php"), join(publicRoot, "api", "index.php"));
} else {
  cpSync(join(template, "public"), publicRoot, { recursive: true });
}
mkdirSync(privateRoot);
if (!update) {
  for (const name of ["config.example.php", "migration.example.php", "backup.sh", "backup.env.example"]) {
    cpSync(join(template, name), join(privateRoot, name));
  }
}
cpSync(join(template, "infrastructure"), join(privateRoot, "deployment"), { recursive: true });
const privateBackend = join(privateRoot, "backend");
mkdirSync(privateBackend);
for (const entry of ["src", "database", "public", "composer.json", "composer.lock", "vendor"]) {
  cpSync(join(backend, entry), join(privateBackend, entry), { recursive: true });
}
mkdirSync(join(privateBackend, "bin"));
for (const name of ["account.php", "backup.php", "historical-document.php", "membership-fees.php", "migrate.php",
  "product-media.php", "reconcile.php", "staff-recovery-plan.php"]) {
  cpSync(join(backend, "bin", name), join(privateBackend, "bin", name));
}
const guides = [
  ["docs/CPANEL-DEPLOYMENT-STEP-BY-STEP.md", "INSTALL.md"],
  ["docs/PRODUCTION-SECURITY-CHECKLIST.md", "PRODUCTION-SECURITY-CHECKLIST.md"],
  ["docs/BACKUP-RESTORE-AND-UPDATES.md", "BACKUP-RESTORE-AND-UPDATES.md"],
  ["docs/COMMON-HOSTING-ERRORS.md", "COMMON-HOSTING-ERRORS.md"],
  ["docs/php-security-hardening.md", "php-security-hardening.md"],
  ["backend/README.md", "backend.md"],
];
const paths = ["public_html", "gym-private"];
if (!update) {
  for (const [source, target] of guides) {
    cpSync(join(root, source), join(release, target));
    paths.push(target);
  }
}

const archive = join(outputParent, basename(release) + "-cpanel.zip");
// Name the directories explicitly so .htaccess is included on every platform.
const windows = process.platform === "win32";
// Use Windows' ZIP-capable bsdtar even when another tar is first on PATH.
const command = windows ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "zip";
const args = windows ? ["-a", "-cf", relative(release, archive)] : ["-qr", archive];
const result = spawnSync(command, [...args, ...paths], { cwd: release, stdio: "inherit" });
if (result.status !== 0) {
  const reason = result.error?.message ?? (result.signal ? `signal ${result.signal}` : `exit code ${result.status}`);
  throw new Error(`Could not create the cPanel ZIP with ${command} (${reason}).`);
}
const checksum = createHash("sha256").update(readFileSync(archive)).digest("hex");
writeFileSync(archive + ".sha256", `${checksum}  ${basename(archive)}\n`);
console.log(release);
console.log(archive);
