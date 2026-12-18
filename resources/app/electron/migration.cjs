'use strict';

const fs = require('fs');
const path = require('path');

const APP_DATA_FILES = ['memories.json', 'settings.json', 'secrets.json', 'local_rag_index.json'];

/**
 * Move a sole legacy profile intact, or copy only missing Yuna-owned data files
 * when both profiles exist. Never overwrite Yuna data or copy Chromium caches.
 * The legacy folder remains available whenever a merge is needed.
 */
function migrateLegacyUserData(legacyUserData, yunaUserData, fsImpl = fs) {
  if (!fsImpl.existsSync(legacyUserData)) return { migrated: [], retained: [] };

  if (!fsImpl.existsSync(yunaUserData)) {
    try {
      fsImpl.renameSync(legacyUserData, yunaUserData);
      return { migrated: ['profile'], retained: [] };
    } catch {
      // Fall through to a safe allowlisted copy if a rename crosses volumes or
      // another process still has part of the profile open.
    }
  }

  fsImpl.mkdirSync(yunaUserData, { recursive: true });
  const migrated = [];
  const retained = [];
  for (const fileName of APP_DATA_FILES) {
    const source = path.join(legacyUserData, fileName);
    const destination = path.join(yunaUserData, fileName);
    if (!fsImpl.existsSync(source) || !fsImpl.lstatSync(source).isFile()) continue;
    if (fsImpl.existsSync(destination)) {
      retained.push(fileName);
      continue;
    }
    try {
      fsImpl.copyFileSync(source, destination, fsImpl.constants.COPYFILE_EXCL);
      migrated.push(fileName);
    } catch (error) {
      if (error?.code === 'EEXIST') retained.push(fileName);
      else throw error;
    }
  }
  return { migrated, retained };
}

module.exports = { APP_DATA_FILES, migrateLegacyUserData };
