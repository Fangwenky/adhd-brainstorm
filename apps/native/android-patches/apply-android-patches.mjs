import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PATCHES_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_GEN_DIR = resolve(PATCHES_DIR, "../src-tauri/gen/android");
const DEFAULT_PACKAGE_NAME = "com.fangwenky.adhdbrainstorm";
const SIGNING_MARKER = "// ADHD_ANDROID_RELEASE_SIGNING";
const SPLASH_DEPENDENCY = 'implementation("androidx.core:core-splashscreen:1.0.1")';

/**
 * Recursively collects all file paths under `rootDir`.
 */
function walkFiles(rootDir) {
  const results = [];
  if (!existsSync(rootDir)) {
    return results;
  }
  const entries = readdirSync(rootDir).sort();
  for (const entry of entries) {
    const fullPath = join(rootDir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      results.push(...walkFiles(fullPath));
    } else if (stat.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

/**
 * Upserts an XML attribute inside a single opening tag string (e.g. `<application ...>`).
 */
export function upsertXmlAttribute(openingTag, attrName, attrValue) {
  const escapedName = attrName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const attrRegex = new RegExp(`(\\s${escapedName}=")([^"]*)(")`);
  if (attrRegex.test(openingTag)) {
    return openingTag.replace(attrRegex, `$1${attrValue}$3`);
  }
  const selfClosing = openingTag.endsWith("/>");
  const suffix = selfClosing ? "/>" : ">";
  const prefix = openingTag.slice(0, openingTag.length - suffix.length);
  return `${prefix}\n        ${attrName}="${attrValue}"${suffix}`;
}

/**
 * Patches `AndroidManifest.xml` idempotently:
 * - Disables Android 14+ predictive back (`enableOnBackInvokedCallback="false"`) so canvas edge gestures don't accidentally exit
 * - Wires `network_security_config` (HTTPS by default, localhost cleartext allowed)
 * - Sets launch SplashScreen theme & `adjustResize` soft input mode on `MainActivity`
 */
export function patchAndroidManifestContent(manifestXml) {
  let updated = manifestXml;

  const appTagMatch = updated.match(/<application\b[\s\S]*?>/);
  if (!appTagMatch) {
    throw new Error("Could not locate <application> tag in AndroidManifest.xml");
  }
  let patchedAppTag = appTagMatch[0];
  patchedAppTag = upsertXmlAttribute(patchedAppTag, "android:enableOnBackInvokedCallback", "false");
  patchedAppTag = upsertXmlAttribute(
    patchedAppTag,
    "android:networkSecurityConfig",
    "@xml/network_security_config",
  );
  patchedAppTag = upsertXmlAttribute(
    patchedAppTag,
    "android:theme",
    "@style/Theme.AdhdBrainstorm.Splash.Default",
  );
  patchedAppTag = upsertXmlAttribute(patchedAppTag, "android:icon", "@mipmap/ic_launcher");
  patchedAppTag = upsertXmlAttribute(
    patchedAppTag,
    "android:roundIcon",
    "@mipmap/ic_launcher_round",
  );
  updated = updated.replace(appTagMatch[0], patchedAppTag);

  const activityTagRegex = /<activity\b[\s\S]*?>/g;
  let patchedMainActivity = false;
  updated = updated.replace(activityTagRegex, (tag) => {
    if (!/android:name="[^"]*MainActivity"/.test(tag)) {
      return tag;
    }
    patchedMainActivity = true;
    let nextTag = upsertXmlAttribute(
      tag,
      "android:theme",
      "@style/Theme.AdhdBrainstorm.Splash.Default",
    );
    nextTag = upsertXmlAttribute(nextTag, "android:windowSoftInputMode", "adjustResize");
    return nextTag;
  });

  if (!patchedMainActivity) {
    throw new Error("Could not locate MainActivity <activity> tag in AndroidManifest.xml");
  }

  return updated;
}

/**
 * Patches `app/build.gradle.kts` idempotently:
 * - Adds `androidx.core:core-splashscreen:1.0.1`
 * - Adds conditional `signingConfigs.release` reading `rootProject.file("keystore.properties")`
 * - Wires `signingConfig = signingConfigs.getByName("release")` into `buildTypes.release` when `keystore.properties` exists
 */
export function patchAppBuildGradleContent(gradleContent) {
  let updated = gradleContent;

  const requiredImports = ["import java.io.FileInputStream", "import java.util.Properties"];
  const missingImports = requiredImports.filter((imp) => !updated.includes(imp));
  if (missingImports.length > 0) {
    updated = `${missingImports.join("\n")}\n${updated}`;
  }

  if (!updated.includes("androidx.core:core-splashscreen")) {
    const depsRegex = /dependencies\s*\{/;
    if (!depsRegex.test(updated)) {
      throw new Error("Could not locate dependencies { } block in app/build.gradle.kts");
    }
    updated = updated.replace(depsRegex, (match) => `${match}\n    ${SPLASH_DEPENDENCY}`);
  }

  if (!updated.includes(SIGNING_MARKER)) {
    const signingBlock = [
      `    ${SIGNING_MARKER}`,
      "    signingConfigs {",
      '        create("release") {',
      '            val keystorePropertiesFile = rootProject.file("keystore.properties")',
      "            if (keystorePropertiesFile.exists()) {",
      "                val keystoreProperties = Properties()",
      "                FileInputStream(keystorePropertiesFile).use { keystoreProperties.load(it) }",
      '                keyAlias = keystoreProperties.getProperty("keyAlias")',
      '                keyPassword = keystoreProperties.getProperty("keyPassword") ?: keystoreProperties.getProperty("password")',
      '                storeFile = file(keystoreProperties.getProperty("storeFile"))',
      '                storePassword = keystoreProperties.getProperty("storePassword") ?: keystoreProperties.getProperty("password")',
      "            }",
      "        }",
      "    }",
      "",
    ].join("\n");

    const buildTypesRegex = /(\n[ \t]*buildTypes\s*\{)/;
    if (!buildTypesRegex.test(updated)) {
      throw new Error("Could not locate buildTypes { } block in app/build.gradle.kts");
    }
    updated = updated.replace(buildTypesRegex, `\n${signingBlock}$1`);

    const releaseBlockRegex = /(getByName\("release"\)\s*\{)/;
    if (!releaseBlockRegex.test(updated)) {
      throw new Error('Could not locate getByName("release") block in app/build.gradle.kts');
    }
    const releaseSigningAttach = [
      '            if (rootProject.file("keystore.properties").exists()) {',
      '                signingConfig = signingConfigs.getByName("release")',
      "            }",
    ].join("\n");
    updated = updated.replace(releaseBlockRegex, `$1\n${releaseSigningAttach}`);
  }

  return updated;
}

/**
 * Renders `MainActivity.kt` preserving the exact generated `package ...` line
 * (and any `TauriActivity` import line if the template uses a separate package).
 */
export function renderPatchedMainActivity(templateKt, existingKt) {
  const pkgMatch = existingKt.match(/^\s*package\s+([A-Za-z0-9_.]+)/m);
  const packageName = pkgMatch?.[1] ?? DEFAULT_PACKAGE_NAME;

  let rendered = templateKt.replace("__ADHD_PACKAGE_NAME__", packageName);

  const tauriImportMatch = existingKt.match(/^\s*import\s+[A-Za-z0-9_.]*TauriActivity\s*$/m);
  if (tauriImportMatch) {
    const importLine = tauriImportMatch[0].trim();
    if (!rendered.includes(importLine)) {
      rendered = rendered.replace(
        `package ${packageName}\n`,
        `package ${packageName}\n\n${importLine}\n`,
      );
    }
  }

  return rendered;
}

/**
 * Applies all deterministic Android patches into a Tauri-generated Android project (`gen/android`).
 */
export function applyAndroidPatches(options = {}) {
  const genDir = resolve(options.genDir ?? DEFAULT_GEN_DIR);
  const patchesDir = resolve(options.patchesDir ?? PATCHES_DIR);

  const appMainDir = join(genDir, "app", "src", "main");
  const javaDir = join(appMainDir, "java");
  const resDir = join(appMainDir, "res");
  const manifestPath = join(appMainDir, "AndroidManifest.xml");
  const appGradlePath = join(genDir, "app", "build.gradle.kts");

  if (!existsSync(genDir) || !existsSync(manifestPath) || !existsSync(appGradlePath)) {
    throw new Error(
      `Tauri Android project not initialized at ${genDir}. Run 'pnpm --dir apps/native tauri android init --ci' first.`,
    );
  }

  // 1. Copy Adaptive Icon drawables, Splash themes, colors, and network_security_config
  const patchResDir = join(patchesDir, "res");
  const copiedResources = [];
  for (const srcPath of walkFiles(patchResDir)) {
    const rel = relative(patchResDir, srcPath);
    const destPath = join(resDir, rel);
    mkdirSync(dirname(destPath), { recursive: true });
    copyFileSync(srcPath, destPath);
    copiedResources.push(rel);
  }

  // Remove default Tauri icon overrides in version-qualified folders that could shadow our vector Adaptive Icon
  const staleResPaths = [
    join(resDir, "drawable-v24", "ic_launcher_foreground.xml"),
    join(resDir, "mipmap-anydpi-v33", "ic_launcher.xml"),
    join(resDir, "mipmap-anydpi-v33", "ic_launcher_round.xml"),
  ];
  for (const stalePath of staleResPaths) {
    if (existsSync(stalePath)) {
      rmSync(stalePath, { force: true });
    }
  }

  // 2. Patch MainActivity.kt (preserving exact generated package declaration)
  const mainActivityCandidates = walkFiles(javaDir).filter(
    (filePath) => filePath.endsWith("/MainActivity.kt") || filePath.endsWith("\\MainActivity.kt"),
  );
  if (mainActivityCandidates.length === 0) {
    throw new Error(`Could not find generated MainActivity.kt under ${javaDir}`);
  }
  const mainActivityPath = mainActivityCandidates[0];
  const existingMainActivity = readFileSync(mainActivityPath, "utf8");
  const templateMainActivity = readFileSync(join(patchesDir, "MainActivity.kt"), "utf8");
  const patchedMainActivity = renderPatchedMainActivity(templateMainActivity, existingMainActivity);
  writeFileSync(mainActivityPath, patchedMainActivity, "utf8");

  // 3. Patch AndroidManifest.xml
  const existingManifest = readFileSync(manifestPath, "utf8");
  const patchedManifest = patchAndroidManifestContent(existingManifest);
  writeFileSync(manifestPath, patchedManifest, "utf8");

  // 4. Patch app/build.gradle.kts
  const existingGradle = readFileSync(appGradlePath, "utf8");
  const patchedGradle = patchAppBuildGradleContent(existingGradle);
  writeFileSync(appGradlePath, patchedGradle, "utf8");

  return {
    genDir,
    mainActivityPath,
    manifestPath,
    appGradlePath,
    copiedResources,
  };
}

function parseCliArgs(argv) {
  let genDir;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--gen-dir" && argv[i + 1]) {
      genDir = argv[i + 1];
      i += 1;
    }
  }
  return { genDir };
}

const invokedAsScript =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (invokedAsScript) {
  const { genDir } = parseCliArgs(process.argv.slice(2));
  const summary = applyAndroidPatches({ genDir });
  console.log(
    `[android-patches] Applied successfully to ${summary.genDir} (${summary.copiedResources.length} resources, MainActivity.kt, AndroidManifest.xml, app/build.gradle.kts).`,
  );
}
