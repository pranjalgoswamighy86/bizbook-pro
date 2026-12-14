// ============================================================
// BizBook Pro - Post-Build Script
// ============================================================
// After `next build`, this script:
//   1. Flattens the standalone output (Next.js 16 may nest it
//      inside <project-name>/ when a parent package.json exists)
//   2. Copies static files, public/, prisma/, .env, db/ into the
//      standalone directory so it's fully self-sufficient
//   3. Verifies critical files are present
// ============================================================

const fs = require("fs");
const path = require("path");

const PROJECT_ROOT = path.resolve(__dirname);
const STANDALONE_DIR = path.join(PROJECT_ROOT, ".next", "standalone");
const NEXT_DIR = path.join(PROJECT_ROOT, ".next");

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function copyRecursive(src, dest) {
  if (!fs.existsSync(src)) {
    console.warn(`[POSTBUILD] Source not found, skipping: ${src}`);
    return;
  }
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    ensureDir(dest);
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    ensureDir(path.dirname(dest));
    fs.copyFileSync(src, dest);
  }
}

function rmRecursive(target) {
  if (!fs.existsSync(target)) return;
  fs.rmSync(target, { recursive: true, force: true });
}

console.log("[POSTBUILD] Starting post-build file synchronization...");

if (!fs.existsSync(STANDALONE_DIR)) {
  console.error(`[POSTBUILD] FATAL: standalone dir not found: ${STANDALONE_DIR}`);
  console.error("[POSTBUILD] Did `next build` succeed? Did next.config.ts have output: 'standalone'?");
  process.exit(1);
}

// ------------------------------------------------------------
// Step 0: Flatten nested project subdirectory if present
// ------------------------------------------------------------
// Next.js 16 sometimes nests the standalone output inside
// `<project-name>/` when it detects a parent package.json
// (treating it as a monorepo root). Detect this and flatten.
// ------------------------------------------------------------
console.log("[POSTBUILD] Checking for nested project subdirectory...");

const expectedServer = path.join(STANDALONE_DIR, "server.js");
if (!fs.existsSync(expectedServer)) {
  // Find a nested server.js
  const entries = fs.readdirSync(STANDALONE_DIR);
  for (const entry of entries) {
    const nestedServer = path.join(STANDALONE_DIR, entry, "server.js");
    if (fs.existsSync(nestedServer) && fs.statSync(nestedServer).isFile()) {
      console.log(`[POSTBUILD] Found nested standalone output in: ${entry}/`);
      const nestedDir = path.join(STANDALONE_DIR, entry);

      // Move everything from nested dir up to STANDALONE_DIR
      for (const item of fs.readdirSync(nestedDir)) {
        const src = path.join(nestedDir, item);
        const dest = path.join(STANDALONE_DIR, item);
        if (fs.existsSync(dest)) {
          // If both exist, prefer the nested one (it's what Next.js built)
          // But preserve our postbuild additions if they're already there
          if (fs.statSync(src).isDirectory() && fs.statSync(dest).isDirectory()) {
            // Merge directories
            for (const sub of fs.readdirSync(src)) {
              copyRecursive(path.join(src, sub), path.join(dest, sub));
            }
          } else {
            rmRecursive(dest);
            copyRecursive(src, dest);
          }
        } else {
          copyRecursive(src, dest);
        }
      }

      // Remove the now-empty nested directory
      rmRecursive(nestedDir);
      console.log(`[POSTBUILD] Flattened nested output.`);
      break;
    }
  }
}

// ------------------------------------------------------------
// Step 1: Copy static files
// ------------------------------------------------------------
console.log("[POSTBUILD] Copying static files...");
const staticSrc = path.join(NEXT_DIR, "static");
const staticDest = path.join(STANDALONE_DIR, ".next", "static");
if (fs.existsSync(staticSrc)) {
  copyRecursive(staticSrc, staticDest);
  console.log("[POSTBUILD] ✅ Static files copied");
} else {
  console.warn("[POSTBUILD] ⚠️  No static directory found");
}

// ------------------------------------------------------------
// Step 2: Copy public directory
// ------------------------------------------------------------
console.log("[POSTBUILD] Copying public directory...");
const publicSrc = path.join(PROJECT_ROOT, "public");
const publicDest = path.join(STANDALONE_DIR, "public");
if (fs.existsSync(publicSrc)) {
  copyRecursive(publicSrc, publicDest);
  console.log("[POSTBUILD] ✅ Public directory copied");
}

// ------------------------------------------------------------
// Step 3: Copy prisma directory
// ------------------------------------------------------------
console.log("[POSTBUILD] Copying prisma directory...");
const prismaSrc = path.join(PROJECT_ROOT, "prisma");
const prismaDest = path.join(STANDALONE_DIR, "prisma");
if (fs.existsSync(prismaSrc)) {
  copyRecursive(prismaSrc, prismaDest);
  console.log("[POSTBUILD] ✅ Prisma directory copied");
}

// ------------------------------------------------------------
// Step 4: Keep secrets out of the standalone build artifact
// ------------------------------------------------------------
// Runtime configuration (DATABASE_URL, encryption keys, API credentials,
// etc.) must be injected by the deployment platform. Never copy a developer
// .env file into the distributable build or invent a SQLite fallback.
console.log("[POSTBUILD] Removing environment files from standalone output...");
for (const entry of fs.readdirSync(STANDALONE_DIR)) {
  if (/^\.env(?:\.|$)/i.test(entry)) {
    rmRecursive(path.join(STANDALONE_DIR, entry));
    console.log(`[POSTBUILD] Removed environment file: ${entry}`);
  }
}

// ------------------------------------------------------------
// Step 4a: Copy and verify the generated BizBook knowledge index
// The build script regenerates this file before Next.js compilation.
// Keep the source artifact beside the standalone server for runtime
// readers and diagnostics; the compiled JSON import is also bundled.
// ------------------------------------------------------------
console.log("[POSTBUILD] Copying generated BizBook knowledge index...");
const knowledgeSrc = path.join(PROJECT_ROOT, "src", "lib", "bizbook-source-index.json");
const knowledgeDest = path.join(STANDALONE_DIR, "src", "lib", "bizbook-source-index.json");
if (!fs.existsSync(knowledgeSrc)) {
  console.error("[POSTBUILD] FATAL: generated knowledge index is missing. Run scripts/build-bizbook-knowledge.js before next build.");
  process.exit(1);
}
let knowledgeChunks;
try { knowledgeChunks = JSON.parse(fs.readFileSync(knowledgeSrc, "utf8")); }
catch (error) { console.error("[POSTBUILD] FATAL: generated knowledge index is not valid JSON:", error.message); process.exit(1); }
if (!Array.isArray(knowledgeChunks) || knowledgeChunks.length === 0) {
  console.error("[POSTBUILD] FATAL: generated knowledge index contains no chunks.");
  process.exit(1);
}
copyRecursive(knowledgeSrc, knowledgeDest);
console.log("[POSTBUILD] Knowledge index copied and verified (" + knowledgeChunks.length + " chunks)");


// Step 4b: Copy .z-ai-config (v4.127 — AI Smart Import needs this!)
// ------------------------------------------------------------
console.log("[POSTBUILD] Syncing .z-ai-config...");
const zaiConfigSrc = path.join(PROJECT_ROOT, ".z-ai-config");
const zaiConfigDest = path.join(STANDALONE_DIR, ".z-ai-config");
if (fs.existsSync(zaiConfigSrc)) {
  fs.copyFileSync(zaiConfigSrc, zaiConfigDest);
  console.log("[POSTBUILD] ✅ .z-ai-config copied");
} else {
  console.log("[POSTBUILD] ⚠️  .z-ai-config not found — AI Smart Import will use fallback config");
}

// ------------------------------------------------------------
// Step 5: Exclude local database files from the standalone artifact
// ------------------------------------------------------------
// Production uses PostgreSQL through the runtime DATABASE_URL. A developer
// SQLite file must never be packaged or shipped as a stale/alternate database.
console.log("[POSTBUILD] Excluding local database files...");
const localDbArtifact = path.join(STANDALONE_DIR, "db", "custom.db");
if (fs.existsSync(localDbArtifact)) {
  fs.rmSync(localDbArtifact, { force: true });
  console.log("[POSTBUILD] Removed local SQLite database from standalone output");
}

// Step 6: Create runtime directories
// ------------------------------------------------------------
console.log("[POSTBUILD] Creating runtime directories...");
ensureDir(path.join(STANDALONE_DIR, "upload"));
ensureDir(path.join(STANDALONE_DIR, "db", "backups"));
ensureDir(path.join(STANDALONE_DIR, "logs"));
console.log("[POSTBUILD] ✅ Runtime directories ready");

// ------------------------------------------------------------
// Step 7: Copy essential node_modules that standalone might miss
// ------------------------------------------------------------
console.log("[POSTBUILD] Copying essential node_modules...");
const essentialModules = [
  "pdf-parse",
  "mammoth",
  "@prisma/client",
  ".prisma",
  "resend",
  "nodemailer",
  "pm2",        // v4.56.2: PM2 for cluster mode
  "axios",      // v4.56.2: Used by Brevo + health monitor
];
const nmDest = path.join(STANDALONE_DIR, "node_modules");
ensureDir(nmDest);

for (const mod of essentialModules) {
  const modSrc = path.join(PROJECT_ROOT, "node_modules", mod);
  const modDest = path.join(nmDest, mod);
  if (fs.existsSync(modSrc)) {
    if (!fs.existsSync(modDest)) {
      try {
        copyRecursive(modSrc, modDest);
        console.log(`[POSTBUILD] ✅ ${mod} copied`);
      } catch (err) {
        console.warn(`[POSTBUILD] ⚠️  Failed to copy ${mod}: ${err.message}`);
      }
    } else {
      console.log(`[POSTBUILD] ✅ ${mod} already present`);
    }
  }
}

// ------------------------------------------------------------
// Step 7b: Verify Prisma binaries
// ------------------------------------------------------------
console.log("[POSTBUILD] Verifying Prisma binaries...");
const prismaClientDir = path.join(nmDest, ".prisma", "client");
if (fs.existsSync(prismaClientDir)) {
  const prismaFiles = fs.readdirSync(prismaClientDir);
  const soFiles = prismaFiles.filter((f) => f.endsWith(".so.node"));
  console.log(`[POSTBUILD] ✅ Prisma client has ${soFiles.length} .so.node binaries:`);
  for (const f of soFiles) {
    console.log(`[POSTBUILD]    - ${f}`);
  }
  if (soFiles.length === 0) {
    console.warn("[POSTBUILD] ⚠️  No Prisma .so.node binaries — DB queries will fail.");
  }
} else {
  console.warn("[POSTBUILD] ⚠️  Prisma client directory missing!");
}


// ------------------------------------------------------------
// Step 7c: Create @prisma/client-<hash> symlink (Turbopack fix)
// ------------------------------------------------------------
// Turbopack generates hashed module names like @prisma/client-2c3a283f134fdcb6
// in the production build, but the actual module is @prisma/client (no hash).
// Without this symlink, the production server crashes with:
//   "Cannot find module '@prisma/client-2c3a283f134fdcb6'"
// ------------------------------------------------------------
console.log("[POSTBUILD] Creating @prisma/client-<hash> symlinks...");
const prismaAtClientDir = path.join(nmDest, "@prisma");
if (fs.existsSync(prismaAtClientDir)) {
  const entries = fs.readdirSync(prismaAtClientDir);
  for (const entry of entries) {
    if (entry.startsWith("client-") && entry !== "client") {
      // Already has a hash variant — skip
      console.log(`[POSTBUILD] ✅ ${entry} already exists`);
      continue;
    }
  }
  // Find what hash the build expects by scanning the server chunks
  const serverChunksDir = path.join(STANDALONE_DIR, ".next", "server", "chunks");
  if (fs.existsSync(serverChunksDir)) {
    const chunkFiles = fs.readdirSync(serverChunksDir);
    const hashPattern = /@prisma\/client-([a-f0-9]+)/g;
    const foundHashes = new Set();
    for (const chunkFile of chunkFiles) {
      const chunkPath = path.join(serverChunksDir, chunkFile);
      if (fs.statSync(chunkPath).isFile()) {
        const content = fs.readFileSync(chunkPath, 'utf-8');
        let match;
        while ((match = hashPattern.exec(content)) !== null) {
          foundHashes.add(match[1]);
        }
      }
    }
    for (const hash of foundHashes) {
      const linkName = `client-${hash}`;
      const linkPath = path.join(prismaAtClientDir, linkName);
      const targetPath = path.join(prismaAtClientDir, "client");
      if (!fs.existsSync(linkPath) && fs.existsSync(targetPath)) {
        fs.symlinkSync("client", linkPath, "dir");
        console.log(`[POSTBUILD] ✅ Created symlink: @prisma/${linkName} → @prisma/client`);
      }
    }
    if (foundHashes.size === 0) {
      // Fallback: create the known hash symlink
      const knownHash = "2c3a283f134fdcb6";
      const linkPath = path.join(prismaAtClientDir, `client-${knownHash}`);
      if (!fs.existsSync(linkPath)) {
        fs.symlinkSync("client", linkPath, "dir");
        console.log(`[POSTBUILD] ✅ Created fallback symlink: @prisma/client-${knownHash} → @prisma/client`);
      }
    }
  }
}

// ------------------------------------------------------------
// Step 8: Final verification (non-blocking — don't fail build)
// ------------------------------------------------------------
console.log("[POSTBUILD] Final verification...");
const criticalFiles = [
  path.join(STANDALONE_DIR, "server.js"),
  path.join(STANDALONE_DIR, ".next", "static"),
  path.join(STANDALONE_DIR, "public"),
  path.join(STANDALONE_DIR, "src", "lib", "bizbook-source-index.json"),
];

// These are checked but NOT required (won't fail the build if missing)
const optionalFiles = [
  path.join(STANDALONE_DIR, "node_modules", ".prisma", "client"),
];

for (const file of criticalFiles) {
  if (!fs.existsSync(file)) {
    console.error(`[POSTBUILD] ❌ MISSING (critical): ${file}`);
    console.error("[POSTBUILD] ❌ Build cannot continue without this file!");
    process.exit(1);
  } else {
    console.log(`[POSTBUILD] ✅ ${path.relative(STANDALONE_DIR, file)}`);
  }
}

for (const file of optionalFiles) {
  if (!fs.existsSync(file)) {
    console.log(`[POSTBUILD] ⚠️  Optional file not found (OK): ${path.relative(STANDALONE_DIR, file)}`);
  } else {
    console.log(`[POSTBUILD] ✅ ${path.relative(STANDALONE_DIR, file)}`);
  }
}

console.log("");
console.log("[POSTBUILD] ========================================");
console.log("[POSTBUILD]  Post-build complete!");
console.log(`[POSTBUILD]  Standalone size: ${getDirSize(STANDALONE_DIR)}`);
console.log("[POSTBUILD] ========================================");

function getDirSize(dir) {
  let total = 0;
  const walk = (currentDir) => {
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch (error) {
      console.warn(`[POSTBUILD] Could not inspect size for ${currentDir}: ${error.message}`);
      return;
    }

    for (const entry of entries) {
      const full = path.join(currentDir, entry.name);
      try {
        // Do not follow symlinks: Prisma's compatibility symlink points back
        // into @prisma/client and following it can recurse indefinitely. Count
        // the link itself, not the target (which is already counted elsewhere).
        const stat = fs.lstatSync(full);
        if (stat.isSymbolicLink()) {
          total += stat.size;
        } else if (stat.isDirectory()) {
          walk(full);
        } else if (stat.isFile()) {
          total += stat.size;
        }
      } catch (error) {
        console.warn(`[POSTBUILD] Could not inspect ${full}: ${error.message}`);
      }
    }
  };
  walk(dir);
  return formatBytes(total);
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

// ------------------------------------------------------------
// Step 9: Final runtime integrity verification
// ------------------------------------------------------------
// Preserve the complete standalone dependency tree. Removing files based on
// extensions or presumed unused modules can break dynamic imports, Prisma,
// PDF parsing, spreadsheet workflows, or platform-specific runtime behavior.
console.log("[POSTBUILD] Verifying runtime integrity...");

const finalPrismaClientDir = path.join(nmDest, ".prisma", "client");
const finalPrismaEngines = fs.existsSync(finalPrismaClientDir)
  ? fs.readdirSync(finalPrismaClientDir).filter((file) => file.endsWith(".so.node"))
  : [];
const hasLinuxPrismaEngine = finalPrismaEngines.some((file) =>
  /debian|rhel|linux/i.test(file)
);
const finalPrismaBinaryRuntime = path.join(nmDest, "@prisma", "client", "runtime", "binary.js");

if (!fs.existsSync(finalPrismaClientDir)) {
  console.error("[POSTBUILD] FATAL: Generated Prisma client directory is missing.");
  process.exit(1);
}
if (!hasLinuxPrismaEngine) {
  console.error("[POSTBUILD] FATAL: No Linux Prisma native query engine remains.");
  process.exit(1);
}
if (!fs.existsSync(finalPrismaBinaryRuntime)) {
  console.error("[POSTBUILD] FATAL: Prisma binary.js runtime is missing.");
  process.exit(1);
}

const requiredRuntimeFiles = [
  path.join(STANDALONE_DIR, "server.js"),
  path.join(STANDALONE_DIR, ".next", "server"),
  path.join(STANDALONE_DIR, ".next", "required-server-files.json"),
  path.join(STANDALONE_DIR, ".next", "routes-manifest.json"),
  path.join(STANDALONE_DIR, ".next", "static"),
  path.join(STANDALONE_DIR, "public"),
  path.join(STANDALONE_DIR, "src", "lib", "bizbook-source-index.json"),
  path.join(nmDest, "@prisma", "client", "runtime", "binary.js"),
  path.join(nmDest, "xlsx", "xlsx.js"),
  path.join(nmDest, "pdfjs-dist", "legacy", "build", "pdf.mjs"),
];

for (const file of requiredRuntimeFiles) {
  if (!fs.existsSync(file)) {
    console.error(`[POSTBUILD] FATAL: Required runtime asset missing: ${path.relative(STANDALONE_DIR, file)}`);
    process.exit(1);
  }
}

console.log(`[POSTBUILD] Retaining ${finalPrismaEngines.length} native Prisma engine(s).`);
console.log("[POSTBUILD] No dependency-pruning pass applied; standalone runtime assets are preserved.");
console.log(`[POSTBUILD] Verified ${requiredRuntimeFiles.length} required runtime assets.`);
console.log(`[POSTBUILD] Final standalone size: ${getDirSize(STANDALONE_DIR)}`);
console.log("[POSTBUILD] ========================================");
