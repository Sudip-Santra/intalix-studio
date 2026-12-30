/**
 * Downloads a published release from GitHub into the website and updates its pages.
 *
 *   pnpm release:fetch            the latest release
 *   pnpm release:fetch v1.0.0     one version
 *
 * Installers go to landing/releases/v<version>/ (ignored by git) and are checked against the
 * release's SHA256SUMS.txt. landing/releases/index.html then lists every version that is in
 * the folder, newest first; delete a version's folder and run this again to take it off.
 * Afterwards upload the contents of landing/ to the server.
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const REPO = "Sudip-Santra/intalix-studio";
const LANDING = path.resolve(import.meta.dirname, "../landing");
const RELEASES = path.join(LANDING, "releases");
const SUMS = "SHA256SUMS.txt";

/** Every installer a release must have, in the order the page shows them. */
const FILES = [
  {
    id: "win-x64",
    os: "Windows",
    ends: "_x64-setup.exe",
    name: "Windows, 64-bit",
    note: "Windows 10 and 11. Right for most PCs.",
  },
  {
    id: "win-arm64",
    os: "Windows",
    ends: "_arm64-setup.exe",
    name: "Windows on ARM",
    note: "PCs with a Snapdragon or other ARM processor.",
  },
  {
    id: "win-x64-msi",
    os: "Windows",
    ends: "_x64_en-US.msi",
    name: "MSI package, 64-bit",
    note: "For IT teams installing on many PCs.",
  },
  {
    id: "win-arm64-msi",
    os: "Windows",
    ends: "_arm64_en-US.msi",
    name: "MSI package, ARM",
    note: "For IT teams installing on many ARM PCs.",
  },
  {
    id: "mac-arm64",
    os: "Mac",
    ends: "_aarch64.dmg",
    name: "Mac with Apple silicon",
    note: "M1 or newer. macOS 13 or later.",
  },
  { id: "mac-x64", os: "Mac", ends: "_x64.dmg", name: "Mac with Intel", note: "macOS 13 or later." },
];

class UserError extends Error {}

/* ---------------------------------- download ---------------------------------- */

async function findRelease(tag) {
  const url = `https://api.github.com/repos/${REPO}/releases/${tag ? `tags/${tag}` : "latest"}`;
  const res = await fetch(url, { headers: { Accept: "application/vnd.github+json" } });
  if (res.status === 404) {
    throw new UserError(
      `${tag ?? "A release"} is not published yet. Check https://github.com/${REPO}/actions and try again when it is done.`,
    );
  }
  if (!res.ok) throw new UserError(`GitHub answered ${res.status} ${res.statusText}. Try again in a few minutes.`);
  return res.json();
}

async function sha256(file) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

async function download(asset, dir, expected) {
  const target = path.join(dir, asset.name);
  if ((await sha256(target).catch(() => null)) === expected) {
    console.log(`  already here  ${asset.name}`);
    return;
  }
  // Written under another name first, so a stopped download never looks like a finished file.
  const partial = `${target}.partial`;
  const res = await fetch(asset.browser_download_url);
  if (!res.ok) throw new UserError(`Could not download ${asset.name}: ${res.status} ${res.statusText}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(partial));
  if ((await sha256(partial)) !== expected) {
    await rm(partial);
    throw new UserError(`${asset.name} does not match its checksum and was removed. Run the command again.`);
  }
  await rename(partial, target);
  console.log(`  downloaded    ${asset.name} (${megabytes(asset.size)})`);
}

async function fetchRelease(tag) {
  const release = await findRelease(tag);
  const version = /^v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1];
  if (!version) throw new UserError(`Unexpected release tag "${release.tag_name}".`);
  console.log(`Intalix Studio ${version}`);

  const files = FILES.map(({ id, ends }) => {
    const asset = release.assets.find((a) => a.name.endsWith(ends));
    if (!asset) throw new UserError(`The release has no file ending in "${ends}".`);
    if (!/^[\w.-]+$/.test(asset.name)) throw new UserError(`Unexpected file name "${asset.name}".`);
    return { id, asset };
  });
  const sumsAsset = release.assets.find((a) => a.name === SUMS);
  if (!sumsAsset) throw new UserError(`The release has no ${SUMS}.`);
  const res = await fetch(sumsAsset.browser_download_url);
  if (!res.ok) throw new UserError(`Could not download ${SUMS}: ${res.status} ${res.statusText}`);
  const sumsText = await res.text();
  const sums = new Map([...sumsText.matchAll(/^([0-9a-f]{64}) [ *](.+)$/gm)].map(([, hash, name]) => [name, hash]));

  const dir = path.join(RELEASES, `v${version}`);
  await mkdir(dir, { recursive: true });
  const results = await Promise.allSettled(
    files.map(({ asset }) => {
      const expected = sums.get(asset.name);
      if (!expected) throw new UserError(`${SUMS} does not list ${asset.name}.`);
      return download(asset, dir, expected);
    }),
  );
  const failed = results.find((r) => r.status === "rejected");
  if (failed) throw failed.reason;

  await writeFile(path.join(dir, SUMS), sumsText);
  // Written last: the page only lists folders that have it, so only complete versions.
  const info = {
    version,
    date: release.published_at.slice(0, 10),
    files: files.map(({ id, asset }) => ({ id, name: asset.name, size: asset.size })),
  };
  await writeFile(path.join(dir, "release.json"), `${JSON.stringify(info, null, 2)}\n`);
}

/* ------------------------------------ pages ------------------------------------ */

const megabytes = (bytes) => `${(bytes / 1_000_000).toFixed(1)} MB`;
const longDate = (iso) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v8m0 0L4.5 6.5M8 10l3.5-3.5M3 13h10" /></svg>`;

/** The versions in landing/releases, newest first. */
async function localReleases() {
  const found = [];
  for (const entry of await readdir(RELEASES, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^v\d+\.\d+\.\d+$/.test(entry.name)) continue;
    const dir = path.join(RELEASES, entry.name);
    const text = await readFile(path.join(dir, "release.json"), "utf8").catch(() => null);
    if (!text) continue;
    const info = JSON.parse(text);
    for (const file of info.files) {
      const size = await stat(path.join(dir, file.name)).then(
        (s) => s.size,
        () => -1,
      );
      if (size !== file.size) {
        throw new UserError(
          `${entry.name}/${file.name} is missing or incomplete. Run: pnpm release:fetch ${entry.name}`,
        );
      }
    }
    found.push(info);
  }
  return found.sort((a, b) => b.version.localeCompare(a.version, "en", { numeric: true }));
}

function renderReleases([latest, ...older]) {
  const base = (r) => `/releases/v${r.version}`;
  const files = FILES.map((f) => ({ ...f, ...latest.files.find((x) => x.id === f.id), label: f.name }));
  const link = (f) => `${base(latest)}/${latest.files.find((x) => x.id === f.id).name}`;
  const pick = files[0];

  const group = (os) => `
        <section class="rel-group grid" aria-labelledby="rel-${os.toLowerCase()}">
          <h2 id="rel-${os.toLowerCase()}">${os}</h2>
          <ul class="rel-files">${files
            .filter((f) => f.os === os)
            .map(
              (f) => `
            <li>
              <a href="${link(f)}" download data-file="${f.id}" data-label="${f.label}" data-size="${megabytes(f.size)}">
                <span class="rel-files__name">${f.label}</span>
                <span class="rel-files__note">${f.note}</span>
                <span class="rel-files__size">${f.name.split(".").pop()} · ${megabytes(f.size)}</span>
                ${ICON}
              </a>
            </li>`,
            )
            .join("")}
          </ul>
        </section>`;

  const history = older.length
    ? `
        <section class="rel-group grid" aria-labelledby="rel-older">
          <h2 id="rel-older">Earlier versions</h2>
          <div class="rel-older">${older
            .map(
              (r) => `
            <details>
              <summary><b>${r.version}</b><time datetime="${r.date}">${longDate(r.date)}</time></summary>
              <ul>${FILES.map((f) => {
                const file = r.files.find((x) => x.id === f.id);
                return `
                <li><a href="${base(r)}/${file.name}" download>${f.name}</a><span>${megabytes(file.size)}</span></li>`;
              }).join("")}
              </ul>
            </details>`,
            )
            .join("")}
          </div>
        </section>`
    : "";

  return `
      <section class="rel-poster">
        <div class="container">
          <dl class="download__meta grid">
            <div><dt class="label">Product</dt><dd>Intalix Studio</dd></div>
            <div><dt class="label">Release</dt><dd>Latest</dd></div>
            <div><dt class="label">Released</dt><dd><time datetime="${latest.date}">${longDate(latest.date)}</time></dd></div>
            <div><dt class="label">Runs on</dt><dd>Windows and macOS</dd></div>
          </dl>
          <h1 class="rel-poster__word reveal"><span class="sr-only">Intalix Studio </span>${latest.version}</h1>
          <div class="download__foot grid">
            <p class="download__lead" id="rel-lead">Download Intalix Studio and export your first PDF or Excel report today.</p>
            <div class="download__act">
              <a class="btn btn--primary btn--xl" id="rel-pick" href="${link(pick)}" download>
                ${ICON}
                <span>Download for ${pick.label}</span>
              </a>
              <p class="download__note"><span id="rel-pick-size">${megabytes(pick.size)}</span> · <a href="#files">All downloads</a></p>
            </div>
          </div>
        </div>
      </section>

      <div class="rel container" id="files">${group("Windows")}${group("Mac")}
        <section class="rel-group grid" aria-labelledby="rel-open">
          <h2 id="rel-open">First start</h2>
          <div class="rel-help">
            <p>The installers are not signed yet, so your computer shows a warning the first time.</p>
            <dl>
              <div><dt>Windows</dt><dd>Choose <b>More info</b>, then <b>Run anyway</b>.</dd></div>
              <div>
                <dt>Mac</dt>
                <dd>
                  Drag the app to Applications and open it once. Then go to <b>System Settings</b>, <b>Privacy &amp; Security</b>,
                  and choose <b>Open Anyway</b>.
                </dd>
              </div>
            </dl>
            <p>
              To check a download, compare it with the
              <a class="rel-link" href="${base(latest)}/${SUMS}" target="_blank">SHA-256 checksums</a>.
            </p>
          </div>
        </section>${history}
      </div>
      `;
}

/** Replaces exactly one place in a file's text; fails loudly if the page was changed. */
function replaceIn(text, pattern, value, where) {
  if (!pattern.test(text)) throw new Error(`Could not find where to write the release in ${where}.`);
  return text.replace(pattern, (_, before, after) => `${before}${value}${after}`);
}

async function updatePages(releases) {
  const { version } = releases[0];
  const page = path.join(RELEASES, "index.html");
  const home = path.join(LANDING, "index.html");
  const llms = path.join(LANDING, "llms-full.txt");
  const [pageText, homeText, llmsText] = await Promise.all([page, home, llms].map((f) => readFile(f, "utf8")));

  const newPage = replaceIn(
    pageText,
    /(<!-- releases:start -->)[\s\S]*(<!-- releases:end -->)/,
    renderReleases(releases),
    "releases/index.html",
  );
  let newHome = replaceIn(homeText, /("softwareVersion": ")[^"]*(")/, version, "index.html");
  newHome = replaceIn(newHome, /(<dd data-version>)[^<]*(<\/dd>)/g, version, "index.html");
  const newLlms = replaceIn(llmsText, /(- \*\*Version:\*\* )\S+()/, version, "llms-full.txt");

  await Promise.all([writeFile(page, newPage), writeFile(home, newHome), writeFile(llms, newLlms)]);
}

/* ------------------------------------- main ------------------------------------- */

try {
  const arg = process.argv[2];
  if (arg && !/^v?\d+\.\d+\.\d+$/.test(arg)) throw new UserError(`"${arg}" is not a version. Example: v1.0.0`);
  await fetchRelease(arg && `v${arg.replace(/^v/, "")}`);
  const releases = await localReleases();
  await updatePages(releases);
  console.log(`\nPages updated. Versions on the site: ${releases.map((r) => r.version).join(", ")}`);
  console.log("Now upload the contents of landing/ to the server.");
} catch (error) {
  console.error(error instanceof UserError ? `\n${error.message}` : error);
  process.exitCode = 1;
}
