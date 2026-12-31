import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { parse } from "yaml";
import { developmentIdentity, entitlementsFor, nestedCode } from "./sign-mygo-app.mjs";

const workflow = parse(readFileSync(new URL("../.github/workflows/release-desktop.yml", import.meta.url), "utf8"));
const signingCheck = workflow.jobs.build.steps.find(step => step.name === "Verify macOS signing configuration").run;

test("desktop release builds only Apple Silicon", () => {
  assert.deepEqual(workflow.jobs.build.strategy.matrix.include.map(entry => entry.arch), ["arm64"]);
});

for (const [name, unsigned, tag, credentials, expected] of [
  ["unsigned Beta can build without Apple credentials", "true", "v0.0.1-beta.1", false, 0],
  ["unsigned stable release can build without Apple credentials", "true", "v0.0.1", false, 0],
  ["signed release still requires Apple credentials", "false", "v0.0.1-beta.1", false, 1],
  ["signed release accepts complete Apple credentials", "false", "v0.0.1-beta.1", true, 0],
]) {
  test(name, () => {
    const env = { PATH: process.env.PATH, RELEASE_UNSIGNED: unsigned, RELEASE_TAG: tag };
    for (const key of ["CSC_LINK", "CSC_KEY_PASSWORD", "APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID"]) {
      env[key] = credentials ? "fixture" : "";
    }
    const result = spawnSync("/bin/bash", ["--noprofile", "--norc", "-e", "-c", signingCheck], { env, encoding: "utf8", timeout: 5000 });
    assert.equal(result.status, expected, result.stdout + result.stderr);
  });
}

test("prepare release accepts the current package version without changing it", () => {
  const prepare = parse(readFileSync(new URL("../.github/workflows/prepare-release.yml", import.meta.url), "utf8"));
  const update = prepare.jobs.prepare.steps.find(step => step.name === "Update package version").run;
  const cwd = mkdtempSync(path.join(os.tmpdir(), "biny-release-version-"));
  const manifest = { name: "release-fixture", version: "0.0.1-beta.1" };
  try {
    writeFileSync(path.join(cwd, "package.json"), JSON.stringify(manifest));
    const result = spawnSync("/bin/bash", ["--noprofile", "--norc", "-e", "-c", update], {
      cwd, env: { PATH: process.env.PATH, VERSION: manifest.version }, encoding: "utf8", timeout: 15000,
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(path.join(cwd, "package.json"), "utf8")), manifest);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("unsigned packager does not receive empty signing credential variables", () => {
  const build = workflow.jobs.build.steps.find(step => step.name === "Build macOS package").run.replaceAll("${{ matrix.arch }}", "arm64");
  const cwd = mkdtempSync(path.join(os.tmpdir(), "biny-release-packager-"));
  try {
    const pnpm = path.join(cwd, "pnpm");
    writeFileSync(pnpm, `#!/bin/sh
if [ "$1" = "exec" ] && [ "$2" = "electron-builder" ]; then
  [ "\${CSC_LINK+x}\${CSC_KEY_PASSWORD+x}\${APPLE_ID+x}\${APPLE_APP_SPECIFIC_PASSWORD+x}\${APPLE_TEAM_ID+x}" = "" ] || exit 42
  printf '%s\\n' "$@"
fi
`);
    chmodSync(pnpm, 0o755);
    const result = spawnSync("/bin/bash", ["--noprofile", "--norc", "-e", "-c", build], {
      cwd, env: { PATH: `${cwd}:${process.env.PATH}`, RELEASE_UNSIGNED: "true", CSC_LINK: "", CSC_KEY_PASSWORD: "", APPLE_ID: "", APPLE_APP_SPECIFIC_PASSWORD: "", APPLE_TEAM_ID: "" },
      encoding: "utf8", timeout: 5000,
    });
    assert.equal(result.status, 0, "Unsigned packaging must remove credential variables, including empty ones");
    const args = result.stdout.split("\n");
    assert.ok(args.includes("--config"));
    assert.ok(args.includes("config/electron-builder.yml"));
    assert.ok(args.includes("--config.mac.identity=-"));
    assert.deepEqual(args.slice(args.indexOf("--mac") + 1, args.indexOf("--arm64")), ["dmg"]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

for (const tag of ["v0.0.1-beta.1", "v0.0.1"]) {
  for (const exists of [false, true]) {
    test(`${tag} release ${exists ? "upload" : "creation"} publishes only DMG installers`, () => {
      const publish = workflow.jobs.publish.steps.find(step => step.name === "Create or update release").run;
      const cwd = mkdtempSync(path.join(os.tmpdir(), "biny-release-assets-"));
      const assets = path.join(cwd, "release-assets");
      try {
        mkdirSync(assets);
        for (const name of ["Biny-arm64.dmg", "biny-mygo-beta-0.0.1-arm64.dmg", "Biny-x64.dmg", "Biny-arm64.zip", "SHA256SUMS.txt"]) {
          writeFileSync(path.join(assets, name), "fixture");
        }
        const gh = path.join(cwd, "gh");
        writeFileSync(gh, `#!/bin/sh
  if [ "$1 $2" = "release view" ]; then exit ${exists ? 0 : 1}; fi
  printf '%s\\n' "$@"
  `);
        chmodSync(gh, 0o755);
        const result = spawnSync("/bin/bash", ["--noprofile", "--norc", "-e", "-c", publish], {
          cwd, env: { PATH: `${cwd}:${process.env.PATH}`, RELEASE_TAG: tag, RELEASE_UNSIGNED: "true" },
          encoding: "utf8", timeout: 5000,
        });
        assert.equal(result.status, 0, result.stdout + result.stderr);
        assert.deepEqual(result.stdout.split("\n").filter(arg => arg.startsWith("release-assets/")).sort((a, b) => a.localeCompare(b)), [
          "release-assets/Biny-arm64.dmg", "release-assets/biny-mygo-beta-0.0.1-arm64.dmg",
        ]);
        const notes = readFileSync(path.join(cwd, "release-notes.md"), "utf8");
        assert.ok(notes.includes("arm64.dmg"));
        assert.ok(!notes.includes("x64.dmg"));
        assert.doesNotMatch(notes, /ZIP|SHA256SUMS/iu);
        if (!exists) {
          assert.ok(result.stdout.split("\n").includes("--notes-file"));
          assert.equal(result.stdout.split("\n").includes("--prerelease"), tag.includes("-"));
        }
        // 稳定版说明里只有 MyGo 那一行可以标为测试版。
        if (!tag.includes("-")) assert.doesNotMatch(notes.replace(/^.*biny-mygo-beta-.*$/mu, ""), /Beta|供测试使用/iu);
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    });
  }
}

test("MyGo release blocks publishing and signs only when a certificate is required", () => {
  const { mygo, publish } = workflow.jobs;
  assert.ok(publish.needs.includes("mygo"));
  const upload = mygo.steps.find(step => step.uses?.startsWith("actions/upload-artifact"));
  assert.match(upload.with.name, /^macos-/u);
  const names = mygo.steps.map(step => step.name);
  assert.ok(names.indexOf("Verify the installed app") > names.indexOf("Build MyGo disk image"));
  const signing = mygo.steps.find(step => step.name === "Import Developer ID certificate");
  assert.equal(signing.if, "env.RELEASE_UNSIGNED != 'true'");
  assert.equal(mygo.env.CSC_LINK, undefined, "依赖安装等步骤不应拿到签名凭据");

  const cwd = mkdtempSync(path.join(os.tmpdir(), "biny-mygo-signing-"));
  try {
    writeFileSync(path.join(cwd, "security"), `#!/bin/sh
echo "$1" >> "$RUNNER_TEMP/calls"
if [ "$1" = "find-identity" ]; then echo "  1) $IDENTITY '$IDENTITY_NAME: Example (TEAM)'"; fi
`);
    chmodSync(path.join(cwd, "security"), 0o755);
    const run = (env) => {
      writeFileSync(path.join(cwd, "github-env"), "");
      const result = spawnSync("/bin/bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", signing.run], {
        env: { PATH: `${cwd}:${process.env.PATH}`, RUNNER_TEMP: cwd, GITHUB_ENV: path.join(cwd, "github-env"), IDENTITY: "ABC123", IDENTITY_NAME: "Developer ID Application", CSC_LINK: "Zml4dHVyZQ==", CSC_KEY_PASSWORD: "fixture", ...env },
        encoding: "utf8", timeout: 5000,
      });
      return { ...result, exported: readFileSync(path.join(cwd, "github-env"), "utf8") };
    };
    const signed = run({});
    assert.equal(signed.status, 0, signed.stdout + signed.stderr);
    assert.equal(signed.exported, "BINY_MYGO_SIGN_IDENTITY=ABC123\n");
    assert.ok(!existsSync(path.join(cwd, "biny-signing.p12")), "导入后必须删除证书文件");
    for (const env of [{ CSC_LINK: "" }, { CSC_KEY_PASSWORD: "" }, { IDENTITY_NAME: "Apple Development" }]) {
      const failed = run(env);
      assert.notEqual(failed.status, 0);
      assert.equal(failed.exported, "");
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("MyGo local builds pick only an Apple Development certificate", () => {
  const development = "B".repeat(40);
  const other = `  1) ${"A".repeat(40)} "Developer ID Application: Example (TEAM)"\n`;
  assert.equal(developmentIdentity(`${other}  2) ${development} "Apple Development: Example (TEAM)"\n     2 valid identities found\n`), development);
  assert.equal(developmentIdentity(`${other}     1 valid identities found\n`), undefined);
});

test("MyGo signs nested code once, from the inside out", () => {
  const app = mkdtempSync(path.join(os.tmpdir(), "biny-nested-code-"));
  const code = Buffer.from("cffaedfe0c000001", "hex");
  const resources = "Contents/Resources";
  const framework = `${resources}/electron/Electron.app/Contents/Frameworks/Core.framework`;
  try {
    for (const [name, data] of Object.entries({
      "Contents/MacOS/Biny": code,
      [`${resources}/runtime/bin/node`]: code,
      [`${resources}/runtime/bin/run.sh`]: "#!/bin/sh\necho ok\n",
      [`${resources}/runtime/Main.class`]: Buffer.from("cafebabe00000041", "hex"),
      [`${resources}/electron/Electron.app/Contents/MacOS/Electron`]: code,
      [`${framework}/Versions/A/Core`]: code,
      [`${framework}/Versions/A/Libraries/gl.dylib`]: Buffer.from("cafebabe00000002", "hex"),
    })) {
      mkdirSync(path.dirname(path.join(app, name)), { recursive: true });
      writeFileSync(path.join(app, name), data);
    }
    symlinkSync("A", path.join(app, framework, "Versions/Current"));
    symlinkSync("Versions/Current/Libraries", path.join(app, framework, "Libraries"));
    assert.deepEqual(nestedCode(app), [
      `${framework}/Versions/A/Libraries/gl.dylib`, framework,
      `${resources}/runtime/bin/node`, `${resources}/electron/Electron.app`,
    ]);
    assert.equal(entitlementsFor(""), "app");
    assert.equal(entitlementsFor(`${resources}/runtime/bin/node`), "node");
    assert.equal(entitlementsFor(`${resources}/runtime/node_modules/@oven/bun-darwin-aarch64/bin/bun`), "node");
    assert.equal(entitlementsFor(`${resources}/electron/Electron.app`), "node");
    assert.equal(entitlementsFor(framework), undefined);
    for (const name of ["app", "node", "calendar", "automation"]) {
      assert.ok(existsSync(new URL(`../native/mygo-desktop/entitlements/${name}.plist`, import.meta.url)));
    }
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});
