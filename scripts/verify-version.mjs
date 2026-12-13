import { readFile } from "node:fs/promises";

const tag = process.argv[2];
const SEMVER_PATTERN = /^(\d+\.\d+\.\d+)(?:-[0-9A-Za-z.-]+)?$/;

if (tag && !/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) {
  console.error("Release tag must use the vX.Y.Z or vX.Y.Z-prerelease format.");
  process.exit(1);
}

const [manifestText, packageText, dashboardText, mcpPackageText] = await Promise.all([
  readFile(new URL("../manifest.json", import.meta.url), "utf8"),
  readFile(new URL("../package.json", import.meta.url), "utf8"),
  readFile(new URL("../dashboard.html", import.meta.url), "utf8"),
  readFile(new URL("../mcp/package.json", import.meta.url), "utf8"),
]);

const manifest = JSON.parse(manifestText);
const packageJson = JSON.parse(packageText);
const serviceVersion = dashboardText.match(/<p[^>]*id="service-version"[^>]*>[\s\S]*?<\/p>/)?.[0] ?? "";
const expectedVersion = tag ? tag.slice(1) : (manifest.version_name || manifest.version);
const versionMatch = expectedVersion.match(SEMVER_PATTERN);
if (!versionMatch) {
  throw new Error("Project version must use X.Y.Z or X.Y.Z-prerelease format.");
}
const expectedNumericVersion = versionMatch[1];
const isPrerelease = expectedVersion !== expectedNumericVersion;

if (manifest.version !== expectedNumericVersion) {
  console.error(`manifest version ${manifest.version} does not match expected numeric version ${expectedNumericVersion}.`);
  process.exit(1);
}

const versions = {
  manifestVersionName: manifest.version_name,
  package: packageJson.version,
  mcpPackage: JSON.parse(mcpPackageText).version,
  dashboardLabel: serviceVersion.match(/aria-label="버전 ([^"]+)"/)?.[1],
  dashboardText: serviceVersion.match(/<strong>([^<]+)<\/strong>/)?.[1],
};

for (const [source, version] of Object.entries(versions)) {
  if (version !== expectedVersion) {
    console.error(`${source} version ${version} does not match ${tag ? `tag ${tag}` : `project version ${expectedVersion}`}.`);
    process.exit(1);
  }
}

const requiredDocs = isPrerelease ? ["RELEASE_NOTES"] : ["RELEASE_NOTES", "TWITTER_POST"];
for (const name of requiredDocs) {
  const file = new URL(`../store-assets/${name}_${expectedVersion}.md`, import.meta.url);
  const content = await readFile(file, "utf8");
  if (!content.trim() || !content.includes(expectedVersion)) {
    throw new Error(`${name} does not describe project version ${expectedVersion}.`);
  }
}

console.log(tag
  ? `Release version verified: ${tag}`
  : `Project versions match: ${expectedVersion}`);
