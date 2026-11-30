// @ts-check
const { getConfig } = require("expo/config");

// Include the major version, which Expo ignores, to prevent OTAs reaching older store binaries.
const { exp } = getConfig(__dirname, { skipPlugins: true });
const majorVersion = exp.version?.match(/^(\d+)\./)?.[1];
if (!majorVersion) {
  throw new Error("fingerprint.config.js could not read the app version from app.config.ts");
}

module.exports = {
  nativeModuleSourceType: "files",
  extraSources: [
    { type: "contents", id: "appMajorVersion", contents: majorVersion },
    // Expo skips symlinks when hashing local modules.
    {
      type: "file",
      filePath: "../../native/apple-speech/AppleSpeechEngine.swift",
      reasons: ["appleSpeech"],
    },
  ],
};
