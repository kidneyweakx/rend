// Metro in a bun workspace: watch the repo root so edits to @repo/core trigger a
// reload, and let Metro resolve from both the app's and the workspace's
// node_modules.
//
// Note what is *not* here: `resolver.disableHierarchicalLookup`. Most monorepo
// Metro snippets set it, which is right for pnpm-style symlinked installs. With
// bun's hoisted linker (see bunfig.toml) a package that needs a different
// version of a shared dependency still gets a nested node_modules — Reanimated
// ships its own semver@7 next to a semver@6 at the root — and turning off
// hierarchical lookup makes Metro walk straight past it.

const { getDefaultConfig } = require('expo/metro-config');
const path = require('node:path');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '../..');

const config = getDefaultConfig(projectRoot);

// Phase 0 embedding bytes are static bundle assets. They are never resolved
// from a runtime URL; the verified copy in the document directory comes from
// these Metro modules only.
config.resolver.assetExts = [...new Set([...config.resolver.assetExts, 'onnx', 'ort', 'txt'])];

config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
];

module.exports = config;
